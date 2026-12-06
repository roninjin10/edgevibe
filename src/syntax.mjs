import ts from "typescript"

const K = ts.SyntaxKind
const regexAfter = new Set(["(", "[", "{", "=", "=>", ",", ":", ";", "return", "throw", "case", "!", "&&", "||", "??"])
export function tokens(source) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, source)
  const result = [], templates = []
  let braces = 0
  for (;;) {
    let kind = scanner.scan()
    if (kind === K.EndOfFileToken) break
    const prev = result.at(-1)
    if (kind === K.SlashToken && (!prev || regexAfter.has(prev.text))) kind = scanner.reScanSlashToken()
    if (kind === K.CloseBraceToken && templates.at(-1) === braces) {
      templates.pop()
      kind = scanner.reScanTemplateToken(false)
    } else if (kind === K.CloseBraceToken) braces--
    if (kind === K.TemplateHead || kind === K.TemplateMiddle) templates.push(braces)
    if (kind === K.OpenBraceToken) braces++
    result.push({ kind, text: scanner.getTokenText(), value: scanner.getTokenValue(), start: scanner.getTokenPos(), end: scanner.getTextPos() })
  }
  return result
}

export function validCron(value) {
  const fields = value.trim().split(/\s+/)
  const bounds = [[0,59],[0,23],[1,31],[1,12],[1,7]]
  return fields.length === 5 && fields.every((field, i) => field.split(",").every(part => {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/([1-9]\d*))?$/.exec(part)
    if (!match) return false
    const [min,max] = bounds[i]
    const [a,b=a] = match[1] === "*" ? [min,max] : match[1].split("-").map(Number)
    return min <= a && a <= b && b <= max && Number(match[2] ?? 1) <= max-min+1
  }))
}

// Bind a TS syntax tree with no ambient declarations to distinguish lexical names
// from host globals. The Vibe compiler independently checks platform access.
export function nodeLeaks(source, fileName = "source.ts") {
  const ast = ts.createSourceFile(fileName + ".ts", source, ts.ScriptTarget.Latest, true)
  const options = { noLib:true, noResolve:true, target:ts.ScriptTarget.Latest }
  const host = {getSourceFile:n=>n===ast.fileName?ast:undefined, getDefaultLibFileName:()=>"", writeFile(){}, getCurrentDirectory:()=>"",getDirectories:()=>[],fileExists:n=>n===ast.fileName,readFile:()=>undefined,getCanonicalFileName:n=>n,useCaseSensitiveFileNames:()=>true,getNewLine:()=>"\n"}
  const checker = ts.createProgram([ast.fileName],options,host).getTypeChecker()
  const diagnostics = []
  function report(node, what) {
    const p = ast.getLineAndCharacterOfPosition(node.getStart(ast))
    diagnostics.push({line:p.line+1,column:p.character+1,code:"EV1006",message:"Node-only dependency " + what})
  }
  function visit(node) {
    const parent = node.parent
    if (ts.isStringLiteralLike(node) && node.text.startsWith("node:") &&
        (parent.moduleSpecifier === node || ts.isExternalModuleReference(parent) ||
         (ts.isCallExpression(parent) && (parent.expression.kind === K.ImportKeyword || parent.expression.getText(ast) === "require")) ||
         (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)))) report(node,node.text)
    if (ts.isIdentifier(node) && /^(process|Buffer)$/.test(node.text)) {
      if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
        if (/^(globalThis|global|window|self)$/.test(parent.expression.getText(ast))) report(node,node.text)
      } else if (!(parent.name === node && !ts.isShorthandPropertyAssignment(parent))) {
        const symbol = ts.isShorthandPropertyAssignment(parent) ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(node)
        if (!symbol?.declarations?.length) report(node,node.text)
      }
    }
    if (ts.isElementAccessExpression(node) && /^(globalThis|global|window|self)$/.test(node.expression.getText(ast)) &&
        ts.isStringLiteralLike(node.argumentExpression) && /^(process|Buffer)$/.test(node.argumentExpression.text)) report(node,node.argumentExpression.text)
    ts.forEachChild(node,visit)
  }
  ts.forEachChild(ast,visit)
  return diagnostics
}
