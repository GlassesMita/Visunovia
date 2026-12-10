// Visunovia Core —— 条件表达式求值
//
// BranchNode / ChoiceNode / LogicNode(conditional) 共用同一套求值器。
// 刻意不使用 eval/new Function：场景文本不是代码，存档里的变量值也不能改写判断。
//
// 支持：数字、字符串、true/false、null、变量名、括号、比较、逻辑（含 and/or/not 别名）、
// 四则运算与一元负号。与旧 engine-core 的语义保持一致，ENG-10/ENG-11 的回归用例依赖它。

// BUG-EXP-1：引号字符串必须整体成一个 token。旧正则把 `"chapter-1"` 拆成
// `"chapter` / `-` / `1"`，导致带连字符、空格或运算符的字符串条件直接解析失败，
// 而调用方又把失败当成 false / 选项不可用——作者只会看到「条件不生效」。
const TOKEN_PATTERN = /\s*(>=|<=|==|!=|&&|\|\||"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[()><+\-*/%!]|[^\s()><+\-*/%!&|="']+)/y

/** 条件表达式里出现但不是变量的词。 */
export const CONDITION_KEYWORDS = new Set([
  'true', 'false', 'null', 'undefined', 'and', 'or', 'not', 'in', 'typeof',
  'NaN', 'Infinity',
])

const IDENTIFIER_PATTERN = /[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*/g

function tokenizeExpression(source) {
  const tokens = []
  let position = 0
  const input = String(source ?? '')
  while (position < input.length) {
    TOKEN_PATTERN.lastIndex = position
    const match = TOKEN_PATTERN.exec(input)
    if (!match || match.index !== position) {
      if (input.slice(position).trim() === '') break
      throw new Error(`条件表达式无法解析: ${input.slice(position)}`)
    }
    position = TOKEN_PATTERN.lastIndex
    tokens.push(match[1])
  }
  return tokens
}

export function truthy(value) {
  return !(value === null || value === undefined || value === false || value === 0 || value === ''
    || (typeof value === 'number' && Number.isNaN(value)))
}

export function numeric(value) {
  const parsed = Number(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

/**
 * 布尔语义转换：用于「任一侧是布尔」的 == / !=。
 *
 * `false == 0`、`false == "false"` 都应为真；`false == "abc"` 则按「非空即真」
 * 为假。数字按 0 为假、其余为真；字符串识别 true/false/null/undefined/NaN
 * 与数字字面量，其余非空字符串视为真。
 */
function booleanMeaning(value) {
  if (typeof value === 'boolean') return value
  if (value === null || value === undefined) return false
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value)
  if (typeof value === 'string') {
    const text = value.trim()
    if (text === '') return false
    const lowered = text.toLowerCase()
    if (lowered === 'false' || lowered === 'null' || lowered === 'undefined' || lowered === 'nan') return false
    if (lowered === 'true') return true
    const parsed = Number(text)
    if (!Number.isNaN(parsed)) return parsed !== 0
    return true
  }
  return Boolean(value)
}

/**
 * 关系比较的数值转换：布尔映射为 0/1，"true"/"false" 也按 1/0 处理。
 * 无法转成数字时返回 NaN，关系运算自然得到 false。
 */
function comparisonNumber(value) {
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number') return value
  if (value === null) return 0
  if (value === undefined) return NaN
  if (typeof value === 'string') {
    const text = value.trim()
    if (text === '') return 0
    const lowered = text.toLowerCase()
    if (lowered === 'true') return 1
    if (lowered === 'false') return 0
    return Number(text)
  }
  return Number(value)
}

/**
 * 值比较（表达式求值与变量条件节点共用）。
 *
 * 任一侧是布尔时：`==` / `!=` 按布尔语义比（`false == 0`、`false == "false"`
 * 为真），`> < >= <=` 按 0/1 数值比（`false > 0` 为假）。
 * `null` / `undefined` 表示「没有值」，不是空串：只有 null/undefined 彼此相等，
 * 与 `""`、`0` 等任何实际值都不相等，关系比较一律为假（`missing < 1` 不能因为
 * 字符串比较 `'' < '1'` 而变成真）。
 * 其余情况维持原语义：两侧都能当数字时按数值比，否则按字符串比——这样
 * `trust >= 1`、`route == "chapter-1"` 都成立。ENG-10 的根因是调用方把变量值
 * 拼进表达式源码，而不是这个函数本身。
 */
export function compareValues(left, operator, right) {
  const leftMissing = left === null || left === undefined
  const rightMissing = right === null || right === undefined
  const leftText = leftMissing ? '' : String(left)
  const rightText = rightMissing ? '' : String(right)
  const booleanInvolved = typeof left === 'boolean' || typeof right === 'boolean'
  if (booleanInvolved) {
    if (operator === '==') return booleanMeaning(left) === booleanMeaning(right)
    if (operator === '!=') return booleanMeaning(left) !== booleanMeaning(right)
    if (operator === '>' || operator === '<' || operator === '>=' || operator === '<=') {
      const a = comparisonNumber(left)
      const b = comparisonNumber(right)
      switch (operator) {
        case '>': return a > b
        case '<': return a < b
        case '>=': return a >= b
        default: return a <= b
      }
    }
  }
  if (leftMissing || rightMissing) {
    switch (operator) {
      case '==': return leftMissing && rightMissing
      case '!=': return !(leftMissing && rightMissing)
      case '>':
      case '<':
      case '>=':
      case '<=': return false
      // contains / startsWith / isEmpty 维持文本语义：缺省值没有内容可比。
      default: break
    }
  }
  const bothNumeric = leftText.trim() !== '' && rightText.trim() !== ''
    && !Number.isNaN(Number(leftText)) && !Number.isNaN(Number(rightText))
  const a = bothNumeric ? Number(leftText) : leftText
  const b = bothNumeric ? Number(rightText) : rightText
  switch (operator) {
    case '==': return a === b
    case '!=': return a !== b
    case '>': return a > b
    case '<': return a < b
    case '>=': return a >= b
    case '<=': return a <= b
    case 'contains': return leftText.includes(rightText)
    case 'startsWith': return leftText.startsWith(rightText)
    case 'isEmpty': return leftText.trim() === ''
    default: throw new Error(`未知比较运算符: ${operator}`)
  }
}

export function evaluateCondition(source, variables = {}) {
  const tokens = tokenizeExpression(source)
  let cursor = 0

  const peek = () => tokens[cursor]
  const next = () => tokens[cursor++]

  const parseOr = () => {
    let value = parseAnd()
    while (peek() === '||' || peek() === 'or') { next(); value = truthy(parseAnd()) || truthy(value) }
    return value
  }
  const parseAnd = () => {
    let value = parseNot()
    while (peek() === '&&' || peek() === 'and') { next(); value = truthy(parseNot()) && truthy(value) }
    return value
  }
  // `not` 关键字是低优先级（低于比较）：`not 信任 >= 3` 是 `not (信任 >= 3)`；
  // `!` 仍由 parseUnary 作为高优先级一元运算处理，两者语义有意不同。
  const parseNot = () => {
    if (peek() === 'not') { next(); return !truthy(parseNot()) }
    return parseCompare()
  }
  const parseCompare = () => {
    const left = parseAdd()
    if (['==', '!=', '>', '<', '>=', '<='].includes(peek())) {
      const operator = next()
      return compareValues(left, operator, parseAdd())
    }
    return left
  }
  const parseAdd = () => {
    let value = parseMultiply()
    while (peek() === '+' || peek() === '-') {
      const operator = next()
      const right = parseMultiply()
      value = operator === '+' ? numeric(value) + numeric(right) : numeric(value) - numeric(right)
    }
    return value
  }
  const parseMultiply = () => {
    let value = parseUnary()
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const operator = next()
      const right = parseUnary()
      if (operator === '*') value = numeric(value) * numeric(right)
      else if (operator === '/') value = numeric(value) / numeric(right)
      else value = numeric(value) % numeric(right)
    }
    return value
  }
  const parseUnary = () => {
    if (peek() === '!') { next(); return !truthy(parseUnary()) }
    if (peek() === '-') { next(); return -numeric(parseUnary()) }
    return parsePrimary()
  }
  const parsePrimary = () => {
    const token = next()
    if (token === undefined) throw new Error('条件表达式意外结束')
    if (token === '(') {
      const value = parseOr()
      if (next() !== ')') throw new Error('条件表达式缺少右括号')
      return value
    }
    // 引号字符串：去掉外层引号并还原 `\"` `\'` `\\`，其余反斜杠保留原样
    if (/^'[\s\S]*'$/.test(token) || /^"[\s\S]*"$/.test(token)) {
      return token.slice(1, -1).replace(/\\(["'\\])/g, '$1')
    }
    if (token === 'true') return true
    if (token === 'false') return false
    if (token === 'null' || token === 'undefined') return null
    if (/^-?\d+(\.\d+)?$/.test(token)) return Number(token)
    if (/^[A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*$/.test(token)) {
      // 未定义变量保持 undefined（不是 null/空串）：作者拼错变量名时
      // `missing == ""` / `missing < 1` 必须为假，不能因为「空值」而误判。
      // 用 hasOwn 避免把 prototype 上的方法（toString 等）读成变量值。
      return Object.hasOwn(variables, token) ? variables[token] : undefined
    }
    throw new Error(`条件表达式中出现无法识别的记号: ${token}`)
  }

  const result = parseOr()
  if (cursor !== tokens.length) throw new Error(`条件表达式存在多余内容: ${tokens.slice(cursor).join(' ')}`)
  return result
}

/**
 * 提取表达式里被读取的变量名（静态检查「读了没写」用）。
 * 与求值器共享同一套关键字表，避免检查器把 true/false 当变量。
 */
export function extractIdentifiers(expression) {
  const text = String(expression ?? '')
  if (!text.trim()) return []
  // BUG-EXP-1：先剥掉引号字符串，否则 "chapter-1" 里的 chapter 会被当成读取了变量
  const withoutStrings = text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, ' ')
  const found = withoutStrings.match(IDENTIFIER_PATTERN) || []
  const result = []
  const seen = new Set()
  for (const raw of found) {
    if (/^\d/.test(raw)) continue
    if (CONDITION_KEYWORDS.has(raw)) continue
    if (seen.has(raw)) continue
    seen.add(raw)
    result.push(raw)
  }
  return result
}
