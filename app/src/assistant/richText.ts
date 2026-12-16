// The little formatting an answer may carry: paragraphs, lists and **negrita**. Nothing else
// is interpreted, so whatever the model writes is shown as text.

export type RichBlock =
  | { readonly kind: "text"; readonly lines: ReadonlyArray<string> }
  | { readonly kind: "bullets" | "numbers"; readonly items: ReadonlyArray<string> }

const BULLET = /^\s*[-*•]\s+(.*)$/
const NUMBER = /^\s*\d+[.)]\s+(.*)$/

export const richBlocks = (text: string): ReadonlyArray<RichBlock> => {
  const blocks: Array<{ kind: RichBlock["kind"]; lines: Array<string> }> = []
  for (const raw of text.split("\n")) {
    const bullet = BULLET.exec(raw)
    const number = bullet === null ? NUMBER.exec(raw) : null
    const kind = bullet !== null ? "bullets" : number !== null ? "numbers" : "text"
    // A title line ("## Resumen") reads as a bold line.
    const line = bullet?.[1] ?? number?.[1] ?? raw.replace(/^\s*#+\s+(.*)$/, "**$1**")
    const last = blocks[blocks.length - 1]
    if (kind === "text" && line.trim() === "") {
      // A blank line ends a paragraph or a list.
      if (last !== undefined && last.lines.length > 0) blocks.push({ kind: "text", lines: [] })
      continue
    }
    if (last !== undefined && last.kind === kind) last.lines.push(line)
    else if (last !== undefined && last.lines.length === 0) {
      last.kind = kind
      last.lines.push(line)
    } else blocks.push({ kind, lines: [line] })
  }
  return blocks.filter((b) => b.lines.length > 0).map((b) => (b.kind === "text" ? { kind: "text", lines: b.lines } : { kind: b.kind, items: b.lines }))
}

/** A line split at **bold**: odd positions are the bold parts. */
export const boldParts = (line: string): ReadonlyArray<string> => line.split(/\*\*(.+?)\*\*/g)
