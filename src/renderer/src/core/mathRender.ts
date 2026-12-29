import { escapeHtml } from '../utils/markdown'

type Renderer = (content: string) => string

function codeSpanEnd(source: string, start: number): number {
  const marker = source.startsWith('```', start) ? '```' : '`'
  const close = source.indexOf(marker, start + marker.length)
  return close < 0 ? source.length : close + marker.length
}

const greek: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ϵ', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ', rho: 'ρ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'ϕ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω'
}

const operators: Record<string, string> = {
  sum: '∑', int: '∫', prod: '∏', infty: '∞', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', times: '×', cdot: '·', pm: '±', to: '→', rightarrow: '→', Rightarrow: '⇒', in: '∈', subset: '⊂', forall: '∀', exists: '∃', partial: '∂', nabla: '∇'
}

function formulaHtml(raw: string, block: boolean): string {
  let value = escapeHtml(raw.trim())
  // 转义优先：以下替换只会把受控的 LaTeX 命令变成固定标签。
  value = value.replace(/\\(text|mathbf|mathrm)\{([^{}]*)\}/g, (_m, command: string, body: string) => {
    const cls = command === 'text' ? 'math-text' : command === 'mathbf' ? 'math-bold' : 'math-roman'
    return `<span class="${cls}">${body}</span>`
  })

  // 分数、根号从内向外处理，分组内容已经是 escapeHtml 结果，绝不重新解释 HTML。
  let previous = ''
  while (previous !== value) {
    previous = value
    value = value.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '<span class="math-frac"><span class="math-num">$1</span><span class="math-den">$2</span></span>')
    value = value.replace(/\\sqrt(?:\[([^\]]*)\])?\{([^{}]*)\}/g, (_m, index: string | undefined, body: string) => `<span class="math-sqrt">${index ? `<sup>${index}</sup>` : ''}√<span class="math-radicand">${body}</span></span>`)
  }
  value = value.replace(/\\([A-Za-z]+)/g, (_m, name: string) => {
    if (Object.hasOwn(greek, name)) return greek[name]
    if (Object.hasOwn(operators, name)) return operators[name]
    return name
  })
  value = value.replace(/\^\{([^{}]*)\}/g, '<sup>$1</sup>')
  value = value.replace(/_\{([^{}]*)\}/g, '<sub>$1</sub>')
  value = value.replace(/\^([A-Za-z0-9])/g, '<sup>$1</sup>')
  value = value.replace(/_([A-Za-z0-9])/g, '<sub>$1</sub>')
  value = value.replace(/[{}]/g, '')
  const className = block ? 'math-formula math-block' : 'math-formula math-inline'
  return `<span class="${className}" role="math">${value}</span>`
}

function matchFormula(source: string, index: number): { end: number; body: string; block: boolean } | null {
  const rest = source.slice(index)
  if (rest.startsWith('$$')) {
    const end = source.indexOf('$$', index + 2)
    return end < 0 ? null : { end: end + 2, body: source.slice(index + 2, end), block: true }
  }
  if (rest.startsWith('\\[')) {
    const end = source.indexOf('\\]', index + 2)
    return end < 0 ? null : { end: end + 2, body: source.slice(index + 2, end), block: true }
  }
  if (rest.startsWith('\\(')) {
    const end = source.indexOf('\\)', index + 2)
    return end < 0 ? null : { end: end + 2, body: source.slice(index + 2, end), block: false }
  }
  if (source[index] !== '$' || /\s/.test(source[index + 1] || '')) return null
  for (let end = index + 1; end < source.length; end++) {
    const char = source[end]
    // 行内公式不能跨行，也不能越过 Markdown 代码的起始反引号。
    if (char === '\n' || char === '\r' || char === '`') return null
    if (char !== '$' || source[end - 1] === '\\' || source[end + 1] === '$') continue
    const body = source.slice(index + 1, end)
    if (!body || /\s$/.test(body) || /\d/.test(source[end + 1] ?? '')) return null
    // 数字开头时必须有明确的数学连接符，避免将相邻金额误认为定界符。
    if (/^\d/.test(body) && !/^\d+(?:[.,]\d+)*\s*[+\-*/=<>^_\\(\[{≤≥≈×÷±·]/.test(body)) return null
    return { end: end + 1, body, block: false }
  }
  return null
}

/** 在 Markdown 渲染前替换公式，代码块和行内代码中的美元符号会原样保留。 */
export function renderMarkdownWithMath(content: string, renderMarkdownFn: Renderer): string {
  if (!content) return renderMarkdownFn(content)
  const formulas: Array<{ body: string; block: boolean }> = []
  const replacements: Array<{ start: number; end: number; token: string }> = []
  let i = 0
  while (i < content.length) {
    if (content[i] === '`') {
      i = codeSpanEnd(content, i)
      continue
    }
    const found = matchFormula(content, i)
    if (found) {
      const token = `INSMATHPLACEHOLDER${formulas.length}END`
      formulas.push({ body: found.body, block: found.block })
      replacements.push({ start: i, end: found.end, token })
      i = found.end
    } else {
      i++
    }
  }
  if (!replacements.length) return renderMarkdownFn(content)
  let masked = content
  for (let j = replacements.length - 1; j >= 0; j--) {
    const item = replacements[j]
    masked = masked.slice(0, item.start) + item.token + masked.slice(item.end)
  }
  let html = renderMarkdownFn(masked)
  formulas.forEach((formula, index) => {
    html = html.replace(`INSMATHPLACEHOLDER${index}END`, () => formulaHtml(formula.body, formula.block))
  })
  return html
}
