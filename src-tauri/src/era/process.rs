//! Runs the EraEPUB program and connects to it through two named pipes, the
//! way ReadEra does: the reader writes requests to the first FIFO and reads
//! responses from the second. The engine runs in its own process, so a crash
//! inside the C++ layout code ends that process and never the app.

use super::protocol::{self, Response, Value};
use std::io::{Read, Write};
use std::path::Path;

#[cfg(unix)]
mod imp {
    use super::*;
    use std::ffi::CString;
    use std::fs::File;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};

    /// Long enough for the first layout of a very large book on a slow phone.
    const REPLY_TIMEOUT: Duration = Duration::from_secs(90);
    const START_TIMEOUT: Duration = Duration::from_secs(15);

    pub struct Process {
        child: Child,
        requests: File,
        replies: Pipe,
        _dir: tempfile::TempDir,
    }

    /// The read end of the reply FIFO. Every read waits with poll() so that a
    /// stalled engine is reported instead of freezing the reader.
    struct Pipe(File);

    impl Read for Pipe {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let mut fd = libc::pollfd { fd: self.0.as_raw_fd(), events: libc::POLLIN, revents: 0 };
            let ms = REPLY_TIMEOUT.as_millis() as i32;
            loop {
                let ready = unsafe { libc::poll(&mut fd, 1, ms) };
                if ready > 0 {
                    return self.0.read(buf);
                }
                if ready == 0 {
                    return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "O motor parou de responder."));
                }
                let error = std::io::Error::last_os_error();
                if error.kind() != std::io::ErrorKind::Interrupted {
                    return Err(error);
                }
            }
        }
    }

    fn fifo(path: &Path) -> std::io::Result<CString> {
        let name = CString::new(path.as_os_str().as_bytes())?;
        if unsafe { libc::mkfifo(name.as_ptr(), 0o600) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(name)
    }

    fn blocking(file: &File) -> std::io::Result<()> {
        let fd = file.as_raw_fd();
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags & !libc::O_NONBLOCK) } < 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }

    impl Process {
        pub fn spawn(program: &Path, scratch: &Path) -> Result<Self, String> {
            // A write to a pipe whose reader died must fail with EPIPE rather
            // than terminate the app (Android's default for SIGPIPE).
            unsafe { libc::signal(libc::SIGPIPE, libc::SIG_IGN) };
            std::fs::create_dir_all(scratch).map_err(|e| e.to_string())?;
            let dir = tempfile::Builder::new().prefix("era-").tempdir_in(scratch).map_err(|e| e.to_string())?;
            let requests_path = dir.path().join("requests");
            let replies_path = dir.path().join("replies");
            let requests_name = fifo(&requests_path).map_err(|e| format!("Falha ao criar o canal do motor: {e}"))?;
            let replies_name = fifo(&replies_path).map_err(|e| format!("Falha ao criar o canal do motor: {e}"))?;
            // Open our end of the replies first without blocking, so the engine's
            // own blocking open of the same FIFO can complete.
            let replies = unsafe { libc::open(replies_name.as_ptr(), libc::O_RDONLY | libc::O_NONBLOCK | libc::O_CLOEXEC) };
            if replies < 0 {
                return Err(format!("Falha ao abrir o canal do motor: {}", std::io::Error::last_os_error()));
            }
            let replies = unsafe { File::from_raw_fd(replies) };
            let mut child = Command::new(program)
                .arg(&requests_path)
                .arg(&replies_path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("Falha ao iniciar o motor de leitura ({}): {e}", program.display()))?;
            // The engine opens the requests FIFO for reading after sending its
            // ready notice. A non-blocking writer open fails with ENXIO until then.
            let started = Instant::now();
            let requests = loop {
                let fd = unsafe { libc::open(requests_name.as_ptr(), libc::O_WRONLY | libc::O_NONBLOCK | libc::O_CLOEXEC) };
                if fd >= 0 {
                    break unsafe { File::from_raw_fd(fd) };
                }
                let error = std::io::Error::last_os_error();
                if error.raw_os_error() != Some(libc::ENXIO) {
                    let _ = child.kill();
                    return Err(format!("Falha ao abrir o canal do motor: {error}"));
                }
                if let Ok(Some(status)) = child.try_wait() {
                    return Err(format!("O motor de leitura encerrou ao iniciar ({status})."));
                }
                if started.elapsed() > START_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("O motor de leitura não respondeu ao iniciar.".into());
                }
                std::thread::sleep(Duration::from_millis(4));
            };
            blocking(&replies).and_then(|_| blocking(&requests)).map_err(|e| e.to_string())?;
            let mut process = Process { child, requests, replies: Pipe(replies), _dir: dir };
            let ready = protocol::read_response(&mut process.replies).map_err(|e| format!("O motor não ficou pronto: {e}"))?;
            if ready.cmd != protocol::CMD_NOTIF_READY {
                return Err("O motor enviou um início inesperado.".into());
            }
            Ok(process)
        }

        pub fn call(&mut self, cmd: u8, args: &[Value]) -> Result<Vec<Value>, String> {
            let reply = protocol::write_request(&mut self.requests, cmd, args)
                .and_then(|_| protocol::read_response(&mut self.replies))
                .map_err(|e| format!("O motor de leitura foi interrompido: {e}"))?;
            Response::ok(reply, cmd + 1)
        }
    }

    impl Drop for Process {
        fn drop(&mut self) {
            if matches!(self.child.try_wait(), Ok(None)) {
                // Ask politely first. QUIT clears the document before exiting.
                let quit = protocol::encode_request(protocol::CMD_REQ_QUIT, &[]);
                let _ = self.requests.write_all(&quit);
                let deadline = Instant::now() + Duration::from_millis(300);
                while Instant::now() < deadline {
                    if !matches!(self.child.try_wait(), Ok(None)) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                let _ = self.child.kill();
            }
            let _ = self.child.wait();
        }
    }
}

#[cfg(not(unix))]
mod imp {
    use super::*;

    /// The OpenReadEra bridge talks through POSIX FIFOs. The Windows build of
    /// Códice needs a port of orebridge's queue to Windows named pipes first.
    pub struct Process;

    impl Process {
        pub fn spawn(_program: &Path, _scratch: &Path) -> Result<Self, String> {
            Err("O motor de leitura ainda não está disponível no Windows.".into())
        }
        pub fn call(&mut self, _cmd: u8, _args: &[Value]) -> Result<Vec<Value>, String> {
            unreachable!()
        }
    }
    #[allow(dead_code)]
    fn _unused(_: &mut dyn Read, _: &mut dyn Write) {}
}

pub use imp::Process;
