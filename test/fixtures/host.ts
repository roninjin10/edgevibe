import { Effect } from "effect"
export const readHost = () => Effect.sync(() => process.env.HOME ?? "")
