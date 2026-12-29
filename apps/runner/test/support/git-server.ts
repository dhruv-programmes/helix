import { execFileSync, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";

/** git over HTTP on this machine, asking for a token the way GitHub does. Serves every repository in `root`. */
export async function serveGit(root: string, token: string, env: NodeJS.ProcessEnv) {
  const programs = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  const backend = join(programs, "git-http-backend");
  // Hooks of the server are shell scripts, and git for Windows brings the shell along.
  const path = [env.PATH, join(programs, "..", "..", "..", "usr", "bin")].join(delimiter);
  const expected = `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  /** Answers with this status instead, for as many requests to a path that contains `path`. */
  const failure = { path: "", status: 500, times: 0 };
  const server: Server = createServer((request, response) => {
    if (request.headers.authorization !== expected) {
      response.writeHead(401, { "www-authenticate": 'Basic realm="git"' }).end();
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    if (failure.times > 0 && url.pathname.includes(failure.path)) {
      failure.times--;
      request.resume();
      response.writeHead(failure.status).end("Something broke");
      return;
    }
    const backendProcess = spawn(backend, [], {
      env: {
        ...env,
        PATH: path,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        HTTP_CONTENT_ENCODING: String(request.headers["content-encoding"] ?? ""),
        HTTP_GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
        REMOTE_USER: "helix",
        REMOTE_ADDR: "127.0.0.1",
      },
      windowsHide: true,
    });
    request.pipe(backendProcess.stdin);
    backendProcess.stdin.on("error", () => {});
    let head: Buffer | null = Buffer.alloc(0);
    backendProcess.stdout.on("data", (chunk: Buffer) => {
      if (!head) return void response.write(chunk);
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      const headers = Object.fromEntries(
        head
          .subarray(0, end)
          .toString("latin1")
          .split("\r\n")
          .map((line) => line.split(/:\s*/, 2) as [string, string]),
      );
      response.writeHead(Number.parseInt(headers.Status ?? "200", 10), headers);
      response.write(head.subarray(end + 4));
      head = null;
    });
    backendProcess.stdout.on("end", () => response.end());
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    failure,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}
