/* Windows stand-in for orebridge/StSocket.cpp. ReadEra can pass an open file
 * descriptor over a Unix socket; Códice always sends the book's path, with an
 * empty socket name, so on Windows every socket simply fails. */
#include "StSocket.h"

StUnixSocketUniqueName::StUnixSocketUniqueName() {}

StSocketBase::StSocketBase(const int sfd) : id(0), socket_fd(sfd) {}
StSocketBase::StSocketBase(StSocketBase&& other) : id(other.id), socket_fd(other.socket_fd) { other.socket_fd = nullsocket; }
void StSocketBase::cleanup() { socket_fd = nullsocket; }
void StSocketBase::close() { socket_fd = nullsocket; }

StSocketConnection::StSocketConnection(const char*) : StSocketBase(nullsocket) {}
bool StSocketConnection::sendFileDescriptor(int) { return false; }
bool StSocketConnection::receiveFileDescriptor(int&) { return false; }

StUnixServerSocket::StUnixServerSocket(StUnixSocketId&, int) : StSocketBase(nullsocket) {}
StSocketConnection StUnixServerSocket::waitForConnection() { return StSocketConnection(nullsocket); }
