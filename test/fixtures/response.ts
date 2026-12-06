import { Effect } from "effect"
export const textResponse = (text: string) =>
  Effect.sync(
    () =>
      new Response(text, {
        headers: { "cache-control": "public, max-age=60" },
      }),
  )
export const readText = (response: Response) =>
  Effect.promise(() => response.text())
