import { createServer } from "node:http"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"

// Both incoming uploads and outgoing downloads observe stream backpressure.
export function serve(worker, env, { port = 0, hostname = "127.0.0.1" } = {}) {
  const server = createServer(async (incoming, outgoing) => {
    const abort = new AbortController()
    outgoing.once("close", () => {
      if (!outgoing.writableFinished) abort.abort()
    })
    try {
      const init = {
        method: incoming.method,
        headers: incoming.headers,
        signal: abort.signal,
      }
      if (!["GET", "HEAD"].includes(init.method))
        Object.assign(init, { body: Readable.toWeb(incoming), duplex: "half" })
      // The "/." prefix stops a "//name/path" target being parsed as a host.
      const target = incoming.url.startsWith("/")
        ? "/." + incoming.url
        : incoming.url
      const request = new Request(
        new URL(target, "http://" + incoming.headers.host),
        init,
      )
      const response = await worker.fetch(request, env)
      outgoing.writeHead(response.status, Array.from(response.headers).flat())
      if (response.body)
        await pipeline(Readable.fromWeb(response.body), outgoing)
      else outgoing.end()
    } catch {
      if (outgoing.headersSent) outgoing.destroy()
      else {
        outgoing.writeHead(500)
        outgoing.end()
      }
    }
  })
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, hostname, () =>
      resolve({
        url:
          "http://" +
          (hostname.includes(":") ? "[" + hostname + "]" : hostname) +
          ":" +
          server.address().port,
        close: () =>
          new Promise((done, fail) =>
            server.close((err) => (err ? fail(err) : done())),
          ),
      }),
    )
  })
}
