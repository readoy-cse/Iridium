import net from "node:net";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import process from "node:process";

const host = "127.0.0.1";
const port = 1420;

const serverIsReady = () => new Promise((ready) => {
  const socket = net.createConnection({ host, port });
  socket.setTimeout(500);
  socket.once("connect", () => {
    socket.destroy();
    ready(true);
  });
  socket.once("timeout", () => {
    socket.destroy();
    ready(false);
  });
  socket.once("error", () => ready(false));
});

if (await serverIsReady()) {
  process.exit(0);
}

const vite = resolve("node_modules", "vite", "bin", "vite.js");
const child = spawn(process.execPath, [vite, "--host", host, "--port", String(port), "--strictPort"], {
  stdio: "ignore",
  detached: true,
  env: process.env,
});
child.unref();

for (let attempt = 0; attempt < 30; attempt += 1) {
  await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  if (await serverIsReady()) process.exit(0);
}

console.error("Vite did not become ready on http://127.0.0.1:1420.");
process.exit(1);
