// Settings for the prefix-command system (the "!" alternative to slash commands).
//
// Environment variables (all optional):
//   COMMAND_PREFIX       The prefix to use. Default "!"  (1-3 characters, no spaces)
//   PREFIX_REPLY_MODE    "dm" (default)  -> private replies are sent to your DMs
//                        "channel"       -> private replies are posted in the channel
//                                           (apikey/backup are ALWAYS private regardless)

const rawPrefix = (process.env.COMMAND_PREFIX || '!').trim();
const PREFIX = rawPrefix && rawPrefix.length <= 3 && !/\s/.test(rawPrefix) ? rawPrefix : '!';

const REPLY_MODE = (process.env.PREFIX_REPLY_MODE || 'dm').trim().toLowerCase() === 'channel' ? 'channel' : 'dm';

// Slash commands answer "only you can see this" (ephemeral). Prefix messages can't do
// that, so those replies go to the user's DMs instead. These commands ALWAYS do that,
// even when PREFIX_REPLY_MODE=channel, because their output is sensitive.
const ALWAYS_PRIVATE_REPLY = new Set(['apikey', 'backup']);

// Inputs that must NEVER be typed or uploaded in a public channel.
//   command -> subcommand path (joined by a space; '' for commands with no subcommands) -> option names
// Typed values are collected through a private pop-up form; files are collected in DMs.
const PRIVATE_INPUTS = {
  apikey: { set: ['key'] },
  backup: { restore: ['file'] },
};

const COOLDOWN_MS = 1000; // minimum gap between one person's prefix commands
const FORM_TIMEOUT_MS = 5 * 60 * 1000; // how long a form waits for the user

function privateInputsFor(commandName, pathNames) {
  const byPath = PRIVATE_INPUTS[commandName];
  if (!byPath) return new Set();
  return new Set(byPath[pathNames.join(' ')] || []);
}

module.exports = {
  PREFIX,
  REPLY_MODE,
  ALWAYS_PRIVATE_REPLY,
  PRIVATE_INPUTS,
  COOLDOWN_MS,
  FORM_TIMEOUT_MS,
  privateInputsFor,
};
