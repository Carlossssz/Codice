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

/// Windows: the same two channels as Windows named pipes. The app creates
/// both ends as the server and passes their names (`\\.\pipe\...`) to the
/// engine, whose bridge opens them with the C runtime like FIFOs
/// (engine/compat/windows). Replies are read with overlapped I/O, so a
/// stalled engine is reported after the same timeout as on Android.
#[cfg(windows)]
mod imp {
    use super::*;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command, Stdio};
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_BROKEN_PIPE, ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, HANDLE,
        INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_INBOUND, PIPE_ACCESS_OUTBOUND};
    use windows_sys::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT};
    use windows_sys::Win32::System::IO::{CancelIo, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

    const REPLY_TIMEOUT: Duration = Duration::from_secs(90);
    const START_TIMEOUT: Duration = Duration::from_secs(15);
    /// The engine runs without a console window.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const BUFFER: u32 = 1 << 20;

    /// A pipe handle opened for overlapped I/O, with its own event.
    struct Pipe {
        handle: HANDLE,
        event: HANDLE,
    }

    unsafe impl Send for Pipe {}

    impl Pipe {
        fn create(name: &str, inbound: bool) -> std::io::Result<Self> {
            let wide: Vec<u16> = std::ffi::OsStr::new(name).encode_wide().chain(Some(0)).collect();
            let access = if inbound { PIPE_ACCESS_INBOUND } else { PIPE_ACCESS_OUTBOUND };
            let handle = unsafe {
                CreateNamedPipeW(wide.as_ptr(), access | FILE_FLAG_OVERLAPPED,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, BUFFER, BUFFER, 0, std::ptr::null())
            };
            if handle == INVALID_HANDLE_VALUE {
                return Err(std::io::Error::last_os_error());
            }
            let event = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
            if event.is_null() {
                let error = std::io::Error::last_os_error();
                unsafe { CloseHandle(handle) };
                return Err(error);
            }
            Ok(Pipe { handle, event })
        }

        /// Waits for the engine to open this pipe, watching that it is alive.
        fn connect(&self, child: &mut Child, deadline: Instant) -> Result<(), String> {
            let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            overlapped.hEvent = self.event;
            if unsafe { ConnectNamedPipe(self.handle, &mut overlapped) } != 0 {
                return Ok(());
            }
            match unsafe { GetLastError() } {
                ERROR_PIPE_CONNECTED => return Ok(()),
                ERROR_IO_PENDING => {}
                code => return Err(format!("Falha ao abrir o canal do motor: {}", std::io::Error::from_raw_os_error(code as i32))),
            }
            loop {
                if unsafe { WaitForSingleObject(self.event, 20) } == WAIT_OBJECT_0 {
                    let mut done = 0u32;
                    if unsafe { GetOverlappedResult(self.handle, &overlapped, &mut done, 0) } == 0 {
                        return Err(format!("Falha ao abrir o canal do motor: {}", std::io::Error::last_os_error()));
                    }
                    return Ok(());
                }
                let gone = match child.try_wait() {
                    Ok(Some(status)) => Some(format!("O motor de leitura encerrou ao iniciar ({status}).")),
                    _ if Instant::now() > deadline => Some("O motor de leitura não respondeu ao iniciar.".into()),
                    _ => None,
                };
                if let Some(message) = gone {
                    unsafe {
                        CancelIo(self.handle);
                        let mut done = 0u32;
                        GetOverlappedResult(self.handle, &overlapped, &mut done, 1);
                    }
                    return Err(message);
                }
            }
        }

        /// One overlapped transfer that waits at most `timeout`.
        fn transfer(&self, buf: *mut u8, len: u32, write: bool, timeout: Duration) -> std::io::Result<usize> {
            let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            overlapped.hEvent = self.event;
            let mut done = 0u32;
            let started = unsafe {
                if write {
                    WriteFile(self.handle, buf, len, &mut done, &mut overlapped)
                } else {
                    ReadFile(self.handle, buf, len, &mut done, &mut overlapped)
                }
            };
            if started == 0 {
                match unsafe { GetLastError() } {
                    ERROR_IO_PENDING => {}
                    ERROR_BROKEN_PIPE => return Ok(0),
                    code => return Err(std::io::Error::from_raw_os_error(code as i32)),
                }
                let ms = timeout.as_millis().min(u32::MAX as u128 - 1) as u32;
                if unsafe { WaitForSingleObject(self.event, ms) } != WAIT_OBJECT_0 {
                    unsafe {
                        CancelIo(self.handle);
                        GetOverlappedResult(self.handle, &overlapped, &mut done, 1);
                    }
                    return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "O motor parou de responder."));
                }
            }
            if unsafe { GetOverlappedResult(self.handle, &overlapped, &mut done, 0) } == 0 {
                return match unsafe { GetLastError() } {
                    ERROR_BROKEN_PIPE => Ok(0),
                    code => Err(std::io::Error::from_raw_os_error(code as i32)),
                };
            }
            Ok(done as usize)
        }
    }

    impl Drop for Pipe {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.handle);
                CloseHandle(self.event);
            }
        }
    }

    impl Read for Pipe {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if buf.is_empty() {
                return Ok(0);
            }
            let len = buf.len().min(u32::MAX as usize) as u32;
            self.transfer(buf.as_mut_ptr(), len, false, REPLY_TIMEOUT)
        }
    }

    impl Write for Pipe {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            if buf.is_empty() {
                return Ok(0);
            }
            let len = buf.len().min(u32::MAX as usize) as u32;
            match self.transfer(buf.as_ptr() as *mut u8, len, true, REPLY_TIMEOUT)? {
                0 => Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "O motor fechou o canal.")),
                n => Ok(n),
            }
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    pub struct Process {
        child: Child,
        requests: Pipe,
        replies: Pipe,
    }

    impl Process {
        pub fn spawn(program: &Path, _scratch: &Path) -> Result<Self, String> {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let id = format!("{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
            let requests_name = format!(r"\\.\pipe\codice-era-{id}-requests");
            let replies_name = format!(r"\\.\pipe\codice-era-{id}-replies");
            let requests = Pipe::create(&requests_name, false).map_err(|e| format!("Falha ao criar o canal do motor: {e}"))?;
            let replies = Pipe::create(&replies_name, true).map_err(|e| format!("Falha ao criar o canal do motor: {e}"))?;
            let mut child = Command::new(program)
                .arg(&requests_name)
                .arg(&replies_name)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Falha ao iniciar o motor de leitura ({}): {e}", program.display()))?;
            // The engine opens the replies pipe, sends its ready notice and only
            // then opens the requests pipe.
            let deadline = Instant::now() + START_TIMEOUT;
            let connected = replies.connect(&mut child, deadline);
            let mut process = match connected {
                Ok(()) => Process { child, requests, replies },
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(e);
                }
            };
            let ready = protocol::read_response(&mut process.replies).map_err(|e| format!("O motor não ficou pronto: {e}"))?;
            if ready.cmd != protocol::CMD_NOTIF_READY {
                return Err("O motor enviou um início inesperado.".into());
            }
            process.requests.connect(&mut process.child, deadline)?;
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
                let quit = protocol::encode_request(protocol::CMD_REQ_QUIT, &[]);
                let _ = self.requests.transfer(quit.as_ptr() as *mut u8, quit.len() as u32, true, Duration::from_millis(300));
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

#[cfg(not(any(unix, windows)))]
mod imp {
    use super::*;

    pub struct Process;

    impl Process {
        pub fn spawn(_program: &Path, _scratch: &Path) -> Result<Self, String> {
            Err("O motor de leitura não está disponível neste sistema.".into())
        }
        pub fn call(&mut self, _cmd: u8, _args: &[Value]) -> Result<Vec<Value>, String> {
            unreachable!()
        }
    }
    #[allow(dead_code)]
    fn _unused(_: &mut dyn Read, _: &mut dyn Write) {}
}

pub use imp::Process;
