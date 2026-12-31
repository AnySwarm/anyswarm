import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { ControlStore, projectIdentity } from "./store.js";
import { InteractiveRun } from "./program.js";
import { deployment } from "./deployment.js";
import { proof } from "./client.js";
import { validate } from "./validate.js";
import { requireValue, type Command } from "./contracts.js";
async function main() {
  const [root, id] = process.argv.slice(2);
  const store = new ControlStore(root);
  const row = store.row(id);
  const requestedClose = row.state === "closing";
  if (!store.claim(id, process.pid)) {
    store.close();
    return;
  }
  requireValue(
    projectIdentity(row.directory).identity === row.project,
    "CONFLICT",
  );
  const command = JSON.parse(row.config) as Command;
  const run = new InteractiveRun(row, store, command);
  let finishing = false;
  let closeExecution: Promise<unknown> | undefined;
  const executeClose = (requestId: string) => {
    closeExecution ??= (async () => {
      const result = await run.action({ action: "close", requestId });
      if ((result as { status?: string }).status === "closing" && !run.view.run)
        while (!finishing && run.view.status !== "closed") await pause(20);
      return run.view.status === "closed"
        ? { status: "confirmed", result: run.view }
        : result;
    })();
    return closeExecution;
  };
  const server = createServer(async (req, res) => {
    const json = (body: unknown) =>
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(body));
    try {
      const url = new URL(req.url!, "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/challenge") {
        const nonce = url.searchParams.get("nonce");
        requireValue(nonce && nonce.length <= 160);
        return json({
          protocol: 1,
          launch: id,
          project: row.project,
          proof: proof(row.token, nonce),
        });
      }
      const actual = Buffer.from(
          String(req.headers["x-anyswarm-control"] ?? ""),
        ),
        expected = Buffer.from(row.token);
      requireValue(
        actual.length === expected.length && timingSafeEqual(actual, expected),
        "DENIED",
      );
      requireValue(req.method === "POST" && url.pathname === "/command");
      let body = "";
      for await (const part of req) {
        body += part;
        requireValue(Buffer.byteLength(body) <= 65536, "FULL");
      }
      const c = validate(JSON.parse(body), false);
      if (["start", "create"].includes(c.action))
        return json({ error: "CONFLICT" });
      if (["inspect", "list"].includes(c.action)) return json(run.snapshot(c));
      const previous = store.command(id, c);
      if (previous.existing)
        return json({
          requestId: c.requestId,
          status: previous.state,
          result: previous.result,
        });
      const pending = (c.action === "close" ? executeClose(c.requestId!) : run.action(c)).then(
        (result) => store.finish(id, c.requestId!, result),
        (error) =>
          store.finish(id, c.requestId!, {
            error: (error as { code?: string }).code ?? "UNAVAILABLE",
          }),
      );
      void pending.catch(() => {});
      // Mutation admission is queryable without waiting for a turn or slow allocation.
      return json({
        requestId: c.requestId,
        status: "pending",
        launch: id,
        run: run.view.run,
      });
    } catch (error) {
      json({ error: (error as { code?: string }).code ?? "UNAVAILABLE" });
    }
  });
  server.requestTimeout = 5000;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  requireValue(address && typeof address !== "string");
  store.endpoint(id, address.port);
  const stop = () => {
    if (finishing) return;
    void run.action({ action: "close", requestId: "signal" }).catch(() => {});
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const deadline = setTimeout(
    () => {
      if (!run.view.run)
        void run
          .action({ action: "close", requestId: "expiry" })
          .catch(() => {});
    },
    Math.max(0, row.deadline - Date.now()),
  );
  let enteredStart = false;
  let closeIssued = false;
  let preparationStarted = false;
  const closePoll = setInterval(() => {
    const request = store.closeRequest(id)[0];
    if (!closeIssued && preparationStarted && request && store.isClosing(id)) {
      closeIssued = true;
      void executeClose(request).catch(() => {});
    }
  }, 20);
  try {
    preparationStarted = true;
    const preparing = deployment(
      row,
      command,
      store.files(id).root,
      (event) => run.observe(event as never),
      run.preparation.signal,
    );
    let preparationDone = false;
    const closeWatcher = (async () => {
      while (!preparationDone && !run.preparation.signal.aborted) {
        const request = store.closeRequest(id)[0];
        if (!closeIssued && request && (requestedClose || store.isClosing(id))) {
          closeIssued = true;
          await executeClose(request);
          return;
        }
        await pause(20);
      }
    })();
    const config = await preparing.finally(() => {
      preparationDone = true;
    });
    await closeWatcher;
    if (store.closeRequest(id).length && (requestedClose || store.isClosing(id))) {
      run.preparation.abort();
      requireValue(false, "CANCELLED");
    }
    requireValue(
      !run.preparation.signal.aborted && Date.now() < row.deadline,
      "EXPIRED",
    );
    // Once start is entered even a rejected promise can leave live writers.
    enteredStart = true;
    await run.start(
      config.profile,
      config.directory,
      config.projectId,
      config.review,
    );
    while (process.platform !== "darwin" && run.view.status === "closing") await pause(250);
  } catch (error) {
    run.view.status = "closed";
    run.view.reason = run.preparation.signal.aborted
      ? Date.now() >= row.deadline
        ? "expired"
        : "cancelled"
      : ((error as { code?: string }).code ?? "UNAVAILABLE");
    if (process.platform === "darwin" && command.workspace === "managed" && !enteredStart)
      run.recordPreparationFailure();
    else {
      store.update(id, run.view);
      store.finishClose(id, { status: "confirmed", result: run.view });
    }
  } finally {
    finishing = true;
    clearInterval(closePoll);
    if (run.view.status === "closed")
      store.finishClose(id, { status: "confirmed", result: run.view });
    clearTimeout(deadline);
    // Allow a fresh client to obtain the final receipt before the owner exits.
    setTimeout(() => {
      server.closeAllConnections();
      server.close();
      store.close();
    }, 1000);
  }
}
void main().catch(() => {
  process.exitCode = 1;
});
