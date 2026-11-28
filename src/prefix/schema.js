// Helpers for reading a slash command's definition (command.data.toJSON()) so the
// prefix system always follows the SAME options the slash command declares.
// Nothing here is hard-coded per command: add or change a slash option and the
// prefix version follows automatically.

const T = {
  SUB: 1,
  GROUP: 2,
  STRING: 3,
  INTEGER: 4,
  BOOLEAN: 5,
  USER: 6,
  CHANNEL: 7,
  ROLE: 8,
  MENTIONABLE: 9,
  NUMBER: 10,
  ATTACHMENT: 11,
};

// "min-cities", "min_cities" and "MIN-CITIES" all mean the same thing.
const norm = (s) => String(s).toLowerCase().replace(/_/g, '-');

const subNodes = (node) => (node.options || []).filter((o) => o.type === T.SUB || o.type === T.GROUP);
const leafOptions = (node) => (node.options || []).filter((o) => o.type >= T.STRING);
const hasSubs = (node) => subNodes(node).length > 0;
const findChild = (node, name) => subNodes(node).find((o) => norm(o.name) === norm(name)) || null;

/**
 * How we ask the user for an option when it's missing:
 *   'pick'       -> a dropdown (choices, yes/no, user, channel, role, mentionable)
 *   'text'       -> a field in a pop-up form (free text and numbers)
 *   'attachment' -> the user uploads a file
 */
function optionKind(opt) {
  if (opt.type === T.ATTACHMENT) return 'attachment';
  if (opt.choices && opt.choices.length) return 'pick';
  if ([T.BOOLEAN, T.USER, T.CHANNEL, T.ROLE, T.MENTIONABLE].includes(opt.type)) return 'pick';
  return 'text';
}

const isRequired = (opt) => Boolean(opt.required);

function usageFor(prefix, commandName, pathNames, node) {
  const head = `${prefix}${commandName}${pathNames.length ? ' ' + pathNames.join(' ') : ''}`;
  if (hasSubs(node)) {
    const subs = subNodes(node).map((s) => s.name).join(' | ');
    return `${head} <${subs}>`;
  }
  const parts = leafOptions(node).map((o) => (o.required ? `<${o.name}>` : `[${o.name}]`));
  return `${head}${parts.length ? ' ' + parts.join(' ') : ''}`;
}

module.exports = { T, norm, subNodes, leafOptions, hasSubs, findChild, optionKind, isRequired, usageFor };
