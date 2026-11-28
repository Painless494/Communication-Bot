// Turns the text after "!command" into: which subcommand, and the raw text of each option.
//
// Supported styles (mix freely):
//   !profile Odyssey                      positional arguments
//   !audit Odyssey military               positional, in the order the slash command lists them
//   !audit nation:Odyssey category:military   named arguments (order doesn't matter)
//   !mail send "Odyssey Prime" Hi Hello there friend     quotes group words; the LAST text argument takes the rest
//   !recruit bulk ?                       a trailing "?" opens the pop-up form even if nothing is required

const { T, norm, subNodes, leafOptions, hasSubs, findChild, optionKind } = require('./schema');

// Phone keyboards turn " into curly quotes, so accept those too.
// (Single quotes are NOT treated as quotes - they'd break words like "Odyssey's".)
const QUOTE_CHARS = new Set(['"', '“', '”', '„', '«', '»']);

function tokenize(input) {
  const tokens = [];
  let i = 0;
  const n = input.length;
  while (i < n) {
    while (i < n && /\s/.test(input[i])) i++;
    if (i >= n) break;
    const start = i;
    let text = '';
    let quoted = false;
    let inQuote = false;
    while (i < n) {
      const ch = input[i];
      if (QUOTE_CHARS.has(ch)) {
        inQuote = !inQuote;
        quoted = true;
        i++;
        continue;
      }
      if (!inQuote && /\s/.test(ch)) break;
      text += ch;
      i++;
    }
    tokens.push({ text, start, end: i, quoted });
  }
  return tokens;
}

function foldRemainder(input, toks, hasNamedAfter) {
  if (toks.length === 1) return toks[0].text;
  if (toks.some((t) => t.quoted) || hasNamedAfter) return toks.map((t) => t.text).join(' ');
  return input.slice(toks[0].start).trim(); // keeps the user's original spacing / line breaks
}

/**
 * @returns {{
 *   error?: string,
 *   path: string[], node: object,
 *   needsSub: boolean,
 *   raw: Object<string,string>,   // option name -> text the user typed
 *   wantForm: boolean,
 * }}
 */
function parseInvocation(json, input) {
  let tokens = tokenize(input);
  let node = json;
  const path = [];

  // Walk down subcommand groups / subcommands.
  while (hasSubs(node) && tokens.length) {
    const child = findChild(node, tokens[0].text);
    if (!child) break;
    path.push(child.name);
    node = child;
    tokens = tokens.slice(1);
  }

  let wantForm = false;
  if (tokens.length && tokens[tokens.length - 1].text === '?' && !tokens[tokens.length - 1].quoted) {
    wantForm = true;
    tokens = tokens.slice(0, -1);
  }

  if (hasSubs(node)) {
    if (tokens.length) {
      const names = subNodes(node).map((s) => `\`${s.name}\``).join(', ');
      return {
        error: `Unknown option \`${tokens[0].text}\`. Choose one of: ${names}`,
        path, node, needsSub: false, raw: {}, wantForm,
      };
    }
    return { path, node, needsSub: true, raw: {}, wantForm };
  }

  const options = leafOptions(node);
  const byName = new Map(options.map((o) => [norm(o.name), o]));
  const raw = {};
  const positional = [];

  // 1) pull out name:value arguments
  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t];
    const m = /^([A-Za-z][\w-]*):([\s\S]*)$/.exec(tok.text);
    const opt = m && byName.get(norm(m[1]));
    if (opt) {
      let value = m[2];
      if (value === '' && t + 1 < tokens.length) {
        // "nation: Odyssey"
        value = tokens[t + 1].text;
        t++;
      }
      raw[opt.name] = value;
    } else {
      positional.push(tok);
    }
  }

  // 2) hand the remaining words to the options that are still empty, in declared order
  const slots = options.filter((o) => optionKind(o) !== 'attachment' && !(o.name in raw));
  const namedStart = tokens.findIndex((t) => /^([A-Za-z][\w-]*):/.test(t.text) && byName.get(norm(t.text.split(':')[0])));
  let p = 0;
  for (let s = 0; s < slots.length && p < positional.length; s++) {
    const slot = slots[s];
    const isLast = s === slots.length - 1;
    if (isLast && slot.type === T.STRING && !(slot.choices && slot.choices.length)) {
      const rest = positional.slice(p);
      raw[slot.name] = foldRemainder(input, rest, namedStart !== -1 && namedStart > tokens.indexOf(rest[0]));
      p = positional.length;
    } else {
      raw[slot.name] = positional[p].text;
      p++;
    }
  }

  if (p < positional.length) {
    return {
      error: `Too many arguments — I didn't know where to put \`${positional[p].text}\`. Use quotes around values with spaces, e.g. \`"Odyssey Prime"\`.`,
      path, node, needsSub: false, raw, wantForm,
    };
  }

  return { path, node, needsSub: false, raw, wantForm };
}

module.exports = { tokenize, parseInvocation };
