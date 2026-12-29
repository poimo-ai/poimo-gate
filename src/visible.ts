// Printable ASCII and Latin-1 graphic characters except soft hyphen.
// Bracket markers cannot be forged by source text. No bidi or combining
// characters are in this list.
export function visible(text: string) {
  return text.replace(/ {4,}|\n(?: *\n){2,} *|[^\x20-\x7e\xa1-\xac\xae-\xff\n]/gu, value => {
    if (value[0] === " ") return "⟦SP × " + value.length + "⟧"
    if (value[0] === "\n") {
      // Preserve the exact order, including indentation after the last LF.
      // Each run describes repetitions of LF followed by N spaces.
      const runs: string[] = []
      let start = 0
      while (start < value.length) {
        let end = value.indexOf("\n", start + 1)
        if (end < 0) end = value.length
        const width = end - start
        while (end + width <= value.length) {
          const next = value.indexOf("\n", end + 1)
          if ((next < 0 ? value.length : next) - end !== width) break
          end += width
        }
        const label = width === 1 ? "LF" : "(LF + SP × " + (width - 1) + ")"
        runs.push(label + " × " + (end - start) / width)
        start = end
      }
      return "⟦" + runs.join(", ") + "⟧"
    }
    return "⟦U+" + value.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0") + "⟧"
  })
}

export function parts(fields: Record<string, string | string[]>[]) {
  const result: [string, string][][] = [[]]
  let size = 0
  function add(label: string, value: string) {
    // Never split a surrogate pair, or split a long whitespace run into
    // unmarked short runs. The concatenation of each field remains exact.
    let offset = 0
    do {
      let end = Math.min(value.length, offset + 16384)
      if (end < value.length && /[\uDC00-\uDFFF]/.test(value[end]!)) end++
      while (end < value.length && /[ \n]/.test(value[end - 1]!) && /[ \n]/.test(value[end]!)) end++
      const chunk = value.slice(offset, end)
      if (size && size + chunk.length + 64 > 17000) {
        result.push([])
        size = 0
      }
      result.at(-1)!.push([offset ? "" : label, chunk])
      size += chunk.length + 64
      offset = end
    } while (offset < value.length)
  }
  fields.forEach((doc, index) => {
    const prefix = index === 0 ? "goal" : index === 1 ? "plan" : "task " + (index - 1)
    for (const [key, value] of Object.entries(doc)) {
      const label = prefix + " / " + key
      if (Array.isArray(value)) {
        add(label, String(value.length))
        value.forEach((item, i) => add(label + " " + (i + 1), item))
      } else add(label, value)
    }
  })
  return result
}
