import { D1Client } from "@effect/sql-d1"
import * as Effect from "effect/Effect"

export const database = (schema) => (db) => {
  const layer = D1Client.layer({ db })
  return { schema, run: (query) => Effect.orDie(Effect.provide(query, layer)) }
}
