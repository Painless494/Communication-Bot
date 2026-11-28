// Converts the text a user typed into the same kinds of values a slash command
// would have received (numbers, booleans, User/Role/Channel objects ...), applying
// the same rules the slash command declares (choices, min/max, length, channel types).

const { T, norm, leafOptions } = require('./schema');

const TRUE_WORDS = new Set(['true', 't', 'yes', 'y', 'on', '1', 'confirm']);
const FALSE_WORDS = new Set(['false', 'f', 'no', 'n', 'off', '0']);

function findChoice(opt, raw) {
  const wanted = norm(raw);
  return (opt.choices || []).find(
    (c) => norm(String(c.value)) === wanted || norm(String(c.name)) === wanted
  );
}

function choiceList(opt) {
  return opt.choices.map((c) => `\`${c.name}\``).join(', ');
}

const idFrom = (raw, regex) => regex.exec(raw)?.[1] || (/^\d{15,25}$/.test(raw) ? raw : null);

async function resolveUser(raw, ctx) {
  const { guild, client } = ctx;
  const id = idFrom(raw, /^<@!?(\d{15,25})>$/);
  if (id) {
    const member = await guild.members.fetch(id).catch(() => null);
    if (member) return { user: member.user, member };
    const user = await client.users.fetch(id).catch(() => null);
    return user ? { user, member: null } : null;
  }
  const name = raw.replace(/^@/, '').toLowerCase();
  const matches = (m) =>
    [m.user?.username, m.displayName, m.user?.tag, m.user?.globalName].some((x) => x && x.toLowerCase() === name);
  let found = guild.members.cache.find(matches);
  if (!found) {
    const results = await guild.members.fetch({ query: name, limit: 5 }).catch(() => null);
    if (results) found = results.find(matches) || (results.size === 1 ? results.first() : null);
  }
  return found ? { user: found.user, member: found } : null;
}

async function resolveRole(raw, ctx) {
  const { guild } = ctx;
  const id = idFrom(raw, /^<@&(\d{15,25})>$/);
  if (id) return guild.roles.cache.get(id) || (await guild.roles.fetch(id).catch(() => null));
  const name = raw.replace(/^@/, '').toLowerCase();
  return guild.roles.cache.find((r) => r.name.toLowerCase() === name) || null;
}

async function resolveChannel(raw, ctx) {
  const { guild } = ctx;
  const id = idFrom(raw, /^<#(\d{15,25})>$/);
  if (id) return guild.channels.cache.get(id) || (await guild.channels.fetch(id).catch(() => null));
  const name = raw.replace(/^#/, '').toLowerCase();
  return guild.channels.cache.find((c) => c.name && c.name.toLowerCase() === name) || null;
}

/**
 * @returns {Promise<{ value: any } | { error: string }>}
 * `value` for user options is { user, member }; for mentionables { user, member } or { role }.
 */
async function coerceOne(opt, rawIn, ctx) {
  const raw = String(rawIn).trim();
  const label = `\`${opt.name}\``;

  switch (opt.type) {
    case T.STRING: {
      if (opt.choices && opt.choices.length) {
        const c = findChoice(opt, raw);
        if (!c) return { error: `${label} must be one of: ${choiceList(opt)}` };
        return { value: String(c.value) };
      }
      // keep the original text (not trimmed) for long messages, but ignore empty input
      const text = String(rawIn);
      if (text.trim() === '') return { error: `${label} can't be empty` };
      if (opt.max_length && text.length > opt.max_length) {
        return { error: `${label} is too long (${text.length}/${opt.max_length} characters)` };
      }
      if (opt.min_length && text.length < opt.min_length) {
        return { error: `${label} is too short (needs at least ${opt.min_length} characters)` };
      }
      return { value: text };
    }

    case T.INTEGER:
    case T.NUMBER: {
      const cleaned = raw.replace(/[,_\s]/g, '');
      const ok = opt.type === T.INTEGER ? /^[+-]?\d+$/.test(cleaned) : /^[+-]?(\d+\.?\d*|\.\d+)$/.test(cleaned);
      if (!ok) return { error: `${label} must be a ${opt.type === T.INTEGER ? 'whole number' : 'number'} (you typed \`${raw}\`)` };
      const num = Number(cleaned);
      if (opt.choices && opt.choices.length) {
        const c = findChoice(opt, raw);
        if (!c) return { error: `${label} must be one of: ${choiceList(opt)}` };
        return { value: Number(c.value) };
      }
      if (opt.min_value !== undefined && num < opt.min_value) return { error: `${label} must be at least ${opt.min_value}` };
      if (opt.max_value !== undefined && num > opt.max_value) return { error: `${label} must be at most ${opt.max_value}` };
      return { value: num };
    }

    case T.BOOLEAN: {
      const w = raw.toLowerCase();
      if (TRUE_WORDS.has(w)) return { value: true };
      if (FALSE_WORDS.has(w)) return { value: false };
      return { error: `${label} must be true or false (you typed \`${raw}\`)` };
    }

    case T.USER: {
      const r = await resolveUser(raw, ctx);
      return r ? { value: r } : { error: `I couldn't find a member matching \`${raw}\` for ${label}. Try mentioning them.` };
    }

    case T.ROLE: {
      const r = await resolveRole(raw, ctx);
      return r ? { value: r } : { error: `I couldn't find a role matching \`${raw}\` for ${label}. Try mentioning it.` };
    }

    case T.CHANNEL: {
      const ch = await resolveChannel(raw, ctx);
      if (!ch) return { error: `I couldn't find a channel matching \`${raw}\` for ${label}. Try #mentioning it.` };
      if (opt.channel_types && opt.channel_types.length && !opt.channel_types.includes(ch.type)) {
        return { error: `${label} can't be that kind of channel (${ch.name}). Pick a regular text channel.` };
      }
      return { value: ch };
    }

    case T.MENTIONABLE: {
      const role = /^<@&/.test(raw) ? await resolveRole(raw, ctx) : null;
      if (role) return { value: { role } };
      const u = await resolveUser(raw, ctx);
      if (u) return { value: u };
      const r = await resolveRole(raw, ctx);
      return r ? { value: { role: r } } : { error: `I couldn't find a user or role matching \`${raw}\` for ${label}.` };
    }

    default:
      return { error: `${label} has a type I can't read from text` };
  }
}

/** Converts every typed option. Returns { typed: {name: value}, errors: [string] } */
async function coerceAll(node, raw, ctx) {
  const typed = {};
  const errors = [];
  for (const opt of leafOptions(node)) {
    if (!(opt.name in raw)) continue;
    const res = await coerceOne(opt, raw[opt.name], ctx);
    if (res.error) errors.push(res.error);
    else typed[opt.name] = res.value;
  }
  return { typed, errors };
}

module.exports = { coerceOne, coerceAll };
