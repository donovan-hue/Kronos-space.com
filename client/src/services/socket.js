import { io } from "socket.io-client";
import { API_URL } from "./apiClient";
const SOCKET_URL = API_URL.replace(/\/api\/?$/, "");
let socket = null;
let connectedToken = "";
const socketListeners = new Set();

function notifySocketListeners() {
  for (const listener of socketListeners) {
    try {
      listener(socket);
    } catch {
      /* un listener defectuoso no debe romper el resto */
    }
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent("kronos:socket-changed"));
    } catch {
      /* entorno sin CustomEvent */
    }
  }
}

export function subscribeSocket(listener) {
  if (typeof listener !== "function") return () => {};
  socketListeners.add(listener);
  return () => socketListeners.delete(listener);
}

export function connectSocket(token) {
  if (!token) return null;
  if (socket && connectedToken === token) return socket;
  connectedToken = token;
  if (socket) {
    // Actualizar credenciales en la misma instancia conserva todos los
    // listeners (`message:new`, `notification:new`, etc.) ya registrados.
    socket.auth = { token };
    if (socket.connected) {
      socket.disconnect().connect();
    } else {
      socket.connect();
    }
    notifySocketListeners();
    return socket;
  }
  socket = io(SOCKET_URL, { auth: { token }, reconnection: true, reconnectionAttempts: Infinity });
  notifySocketListeners();
  return socket;
}
export function getSocket() { return socket; }
export function disconnectSocket() {
  if (socket) socket.disconnect();
  socket = null;
  connectedToken = "";
  notifySocketListeners();
}
