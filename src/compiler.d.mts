export interface LowerInput {
  readonly fileName: string
  readonly source: string
}
export interface Span {
  readonly line: number
  readonly column: number
  readonly length: number
}
export interface Segment {
  readonly lowered: Span
  readonly source: Span
}
export interface LowerDiagnostic {
  readonly line: number
  readonly column?: number
  readonly code: string
  readonly message: string
}
export interface LowerOutput {
  readonly code: string
  readonly segments: ReadonlyArray<Segment>
  readonly diagnostics: ReadonlyArray<LowerDiagnostic>
}
export declare function lower(input: LowerInput): LowerOutput
export interface WorkerMetadata {
  name: string
  compatibilityDate: string
  maxBundleKb: number
}
export interface Binding {
  kind: "KV" | "D1" | "R2" | "Cache" | "Var"
  name: string
  schema?: string
}
export interface Route {
  method: string
  path: string
  name: string
  api: string
  sections: string[]
  status: number
  errors: { type: string; status: number }[]
  raw: boolean
}
export declare function analyze(
  input: LowerInput,
): LowerOutput & {
  worker?: WorkerMetadata
  bindings: Binding[]
  routes: Route[]
  crons: { name: string; schedule: string }[]
}
