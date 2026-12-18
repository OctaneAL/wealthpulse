export type MathEvaluationResult =
  | {
      ok: true;
      value: number;
      isExpression: boolean;
      isRelative: boolean;
    }
  | {
      ok: false;
      error: string;
    };

type Token =
  | { type: 'number'; value: number }
  | { type: 'op'; value: '+' | '-' | '*' | '/' }
  | { type: 'lparen' }
  | { type: 'rparen' };

function roundToCents(num: number): number {
  const rounded = Math.round((num + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Normalizes localized decimal commas safely:
 * - Single comma with 1-2 digits and no dot in token (e.g. "125,50") -> "125.50"
 * - Comma thousand separators when dot is also present (e.g. "12,400.50") -> "12400.50"
 */
function normalizeNumberToken(raw: string): number | null {
  let cleaned = raw;
  const commaCount = (cleaned.match(/,/g) || []).length;
  const dotCount = (cleaned.match(/\./g) || []).length;

  if (commaCount > 0 && dotCount > 0) {
    // Expect commas before dot as thousand separators: 12,400.50
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      return null;
    }
    cleaned = cleaned.replace(/,/g, '');
  } else if (commaCount === 1 && dotCount === 0) {
    // Guard against ambiguous single-comma 3-digit numbers like "12,400" (English thousands)
    // being silently divided by 1,000 into 12.4.
    if (/^[1-9]\d{0,2},\d{3}$/.test(cleaned)) {
      return null;
    }
    cleaned = cleaned.replace(',', '.');
  } else if (commaCount > 1 && dotCount === 0) {
    // Check strict 3-digit thousand separator pattern e.g. 1,250,000
    if (/^\d{1,3}(,\d{3})+$/.test(cleaned)) {
      cleaned = cleaned.replace(/,/g, '');
    } else {
      return null;
    }
  }

  if ((cleaned.match(/\./g) || []).length > 1) {
    return null;
  }
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) {
    return null;
  }

  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function tokenize(expr: string): { ok: true; tokens: Token[] } | { ok: false; error: string } {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];

    if (ch === ' ' || ch === '\t' || ch === '\u00A0' || ch === '\u202F') {
      i++;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }

    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }

    if ((ch >= '0' && ch <= '9') || ch === '.' || ch === ',') {
      let start = i;
      while (
        i < expr.length &&
        ((expr[i] >= '0' && expr[i] <= '9') || expr[i] === '.' || expr[i] === ',')
      ) {
        i++;
      }
      const rawNum = expr.slice(start, i);
      const num = normalizeNumberToken(rawNum);
      if (num === null) {
        if (/^[1-9]\d{0,2},\d{3}$/.test(rawNum)) {
          return {
            ok: false,
            error: `Ambiguous comma in "${rawNum}" — use "${rawNum.replace(',', '')}" or "."`,
          };
        }
        return { ok: false, error: `Invalid number "${rawNum}"` };
      }
      tokens.push({ type: 'number', value: num });
      continue;
    }

    return { ok: false, error: `Unexpected character "${ch}"` };
  }

  return { ok: true, tokens };
}

class Parser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): number {
    if (this.tokens.length === 0) {
      throw new Error('Empty expression');
    }
    const result = this.parseAddSub();
    if (this.pos < this.tokens.length) {
      throw new Error('Unexpected trailing token');
    }
    if (!Number.isFinite(result)) {
      throw new Error('Result is not a finite number');
    }
    return result;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    const tok = this.tokens[this.pos];
    if (!tok) throw new Error('Unexpected end of expression');
    this.pos++;
    return tok;
  }

  private parseAddSub(): number {
    let left = this.parseMulDiv();
    while (true) {
      const next = this.peek();
      if (next && next.type === 'op' && (next.value === '+' || next.value === '-')) {
        this.consume();
        const right = this.parseMulDiv();
        left = next.value === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  }

  private parseMulDiv(): number {
    let left = this.parseUnary();
    while (true) {
      const next = this.peek();
      if (next && next.type === 'op' && (next.value === '*' || next.value === '/')) {
        this.consume();
        const right = this.parseUnary();
        if (next.value === '/') {
          if (right === 0) {
            throw new Error('Division by zero');
          }
          left = left / right;
        } else {
          left = left * right;
        }
      } else {
        break;
      }
    }
    return left;
  }

  private parseUnary(): number {
    const next = this.peek();
    if (next && next.type === 'op' && (next.value === '+' || next.value === '-')) {
      this.consume();
      const operand = this.parseUnary();
      return next.value === '-' ? -operand : operand;
    }
    return this.parsePrimary();
  }

  private parsePrimary(): number {
    const next = this.peek();
    if (!next) {
      throw new Error('Expected number or "("');
    }
    if (next.type === 'number') {
      this.consume();
      return next.value;
    }
    if (next.type === 'lparen') {
      this.consume();
      const inner = this.parseAddSub();
      const closing = this.peek();
      if (!closing || closing.type !== 'rparen') {
        throw new Error('Missing closing parenthesis ")"');
      }
      this.consume();
      return inner;
    }
    throw new Error('Unexpected operator');
  }
}

/**
 * Evaluates inline math entered in the Fast Snapshot Logger:
 * - Plain numbers: "12400", "5125.50", "-200"
 * - Arithmetic expressions: "12400 - 320" -> 12080, "5000 + 125.50" -> 5125.5
 * - Relative deltas starting with '+' (or '=+' / '=-'):
 *   "+450" with baseValue=5000 -> 5450
 *   "+-320" or "=-320" with baseValue=5000 -> 4680
 */
export function evaluateInlineMath(
  rawInput: string,
  baseValue = 0
): MathEvaluationResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Value cannot be empty' };
  }

  const safeBase = Number.isFinite(baseValue) ? baseValue : 0;

  let expr = trimmed;
  let isRelative = false;

  if (expr.startsWith('=')) {
    expr = expr.slice(1).trim();
    if (!expr) {
      return { ok: false, error: 'Empty formula' };
    }
    if (expr.startsWith('+') || expr.startsWith('-')) {
      isRelative = true;
    }
  } else if (expr.startsWith('+')) {
    isRelative = true;
  }

  // Collapse Unicode non-breaking spaces (\u00A0 / \u202F) used as Polish thousand separators
  // in pasted bank strings (e.g. "12\u00A0400,50" -> "12400,50") while keeping plain ASCII "100 200" invalid.
  while (/(\d)[\u00A0\u202F](\d{3}(?:[^\d]|$))/.test(expr)) {
    expr = expr.replace(/(\d)[\u00A0\u202F](\d{3}(?:[^\d]|$))/g, '$1$2');
  }

  const tokenized = tokenize(expr);
  if (!tokenized.ok) {
    return tokenized;
  }

  if (tokenized.tokens.length === 0) {
    return { ok: false, error: 'Value cannot be empty' };
  }

  try {
    const parser = new Parser(tokenized.tokens);
    const parsedValue = parser.parse();
    const finalValue = isRelative ? safeBase + parsedValue : parsedValue;

    if (!Number.isFinite(finalValue)) {
      return { ok: false, error: 'Invalid numeric result' };
    }

    const isPlainSingleNumber =
      !isRelative &&
      (tokenized.tokens.length === 1 ||
        (tokenized.tokens.length === 2 &&
          tokenized.tokens[0].type === 'op' &&
          tokenized.tokens[0].value === '-' &&
          tokenized.tokens[1].type === 'number'));

    return {
      ok: true,
      value: roundToCents(finalValue),
      isExpression: !isPlainSingleNumber,
      isRelative,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid math expression',
    };
  }
}
