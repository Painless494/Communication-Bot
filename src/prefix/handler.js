// Prefix-command entry point: "!recruit stats", "!audit nation:Odyssey", "!help" ...
//
// Flow:  message -> find the SAME command module slash commands use -> read arguments
//        -> (ask for anything missing with a form) -> build a PrefixInteraction
//        -> command.execute(interaction).
//
// The command's own permission checks, validation and confirmation options all run
// untouched, because the command can't tell this apart from a slash command.

const { PermissionsBitField } = require('discord.js');
const { PREFIX, COOLDOWN_MS, privateInputsFor } = require('./config');
const { T, leafOptions, hasSubs, optionKind, usageFor, findChild } = require('./schema');
const { parseInvocation } = require('./parser');
const { coerceAll } = require('./resolve');
const { PrefixOptions } = require('./options');
const { PrefixInteraction, PrefixDeliveryError } = require('./interaction');
const { runWizard } = require('./wizard');

const lastRun = new Map(); // userId -> timestamp, to stop accidental double-sends

const quiet = { parse: [], repliedUser: false };

async function say(message, content) {
  return message.reply({ content, allowedMentions: quiet }).catch(() => null);
}

async function warnPrivateInput(message, what) {
  await message.delete().catch(() => {});
  const text =
    `🔒 For your safety I don't accept ${what} typed or uploaded in a channel, so I removed your message.\n` +
    `Type the command again **without** it and I'll open a private form instead.\n` +
    `If that was a real API key or backup file, treat it as exposed: generate a new key in Politics & War ` +
    `(Account → API Key) and delete any copies.`;
  const sent = await message.author.send(text).catch(() => null);
  if (!sent) await message.channel.send({ content: `<@${message.author.id}> ${text}`, allowedMentions: { users: [message.author.id] } }).catch(() => {});
}

function attachmentValues(node, message) {
  const typed = {};
  const files = [...message.attachments.values()];
  leafOptions(node)
    .filter((o) => optionKind(o) === 'attachment')
    .forEach((opt, idx) => {
      if (files[idx]) typed[opt.name] = files[idx];
    });
  return typed;
}

async function handlePrefixMessage(message) {
  if (!message.guild || message.author.bot || message.webhookId || message.system) return;
  const content = message.content;
  if (!content || !content.startsWith(PREFIX)) return;

  const m = /^(\S+)([\s\S]*)$/.exec(content.slice(PREFIX.length));
  if (!m) return;
  const commandName = m[1].toLowerCase();
  const command = message.client.commands.get(commandName);
  if (!command) return; // not one of ours (maybe another bot's command) - stay silent

  // Don't try to answer where we aren't allowed to speak.
  const me = message.guild.members.me;
  const perms = me ? message.channel.permissionsFor(me) : null;
  if (perms && !perms.has([PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages])) return;

  // One command at a time per person, with a short cooldown.
  const now = Date.now();
  if (now - (lastRun.get(message.author.id) || 0) < COOLDOWN_MS) return;
  lastRun.set(message.author.id, now);

  const member = message.member || (await message.guild.members.fetch(message.author.id).catch(() => null));
  if (!member) return;

  const json = command.data.toJSON();

  // Honour a command's Discord-side permission requirement too (slash enforces it automatically).
  if (json.default_member_permissions && !member.permissions.has(BigInt(json.default_member_permissions))) {
    await say(message, "❌ You don't have permission to use this command.");
    return;
  }

  const ctx = { guild: message.guild, client: message.client };

  // ---- read the arguments ----
  const parsed = parseInvocation(json, m[2]);
  if (parsed.error) {
    await say(message, `❌ ${parsed.error}\nUsage: \`${usageFor(PREFIX, commandName, parsed.path, parsed.node)}\``);
    return;
  }

  let path = parsed.path;
  let node = parsed.node;
  let typed = {};

  if (!parsed.needsSub) {
    // Secrets and private files must never be handled in public.
    const privateSet = privateInputsFor(commandName, path);
    const opts = leafOptions(node);
    const typedSecret = opts.find((o) => privateSet.has(o.name) && optionKind(o) !== 'attachment' && o.name in parsed.raw);
    const uploadedSecret = opts.find((o) => privateSet.has(o.name) && optionKind(o) === 'attachment') && message.attachments.size > 0;
    if (typedSecret || uploadedSecret) {
      await warnPrivateInput(message, typedSecret ? `\`${typedSecret.name}\` values` : 'this file');
      return;
    }

    const converted = await coerceAll(node, parsed.raw, ctx);
    if (converted.errors.length) {
      await say(message, `❌ ${converted.errors.join('\n❌ ')}\nUsage: \`${usageFor(PREFIX, commandName, path, node)}\``);
      return;
    }
    typed = { ...converted.typed, ...attachmentValues(node, message) };
  }

  // ---- ask for whatever is missing ----
  const missingRequired = parsed.needsSub
    ? true
    : leafOptions(node).some((o) => o.required && !(o.name in typed));

  if (parsed.needsSub || missingRequired || parsed.wantForm) {
    const result = await runWizard({
      message,
      command,
      json,
      start: { path, node, typed, raw: parsed.raw, wantForm: parsed.wantForm },
    });
    if (!result) return; // cancelled or timed out
    path = result.path;
    node = result.node;

    // The subcommand may have been chosen in the form, so re-check files attached to the original message.
    const chosenPrivate = privateInputsFor(commandName, path);
    const privateFileOption = leafOptions(node).some((o) => chosenPrivate.has(o.name) && optionKind(o) === 'attachment');
    if (privateFileOption && message.attachments.size > 0) {
      await warnPrivateInput(message, 'this file');
      return;
    }
    typed = { ...attachmentValues(node, message), ...result.typed };
  }

  // ---- run it exactly like the slash command ----
  const hasGroup = path.length > 0 && findChild(json, path[0])?.type === T.GROUP;
  const options = new PrefixOptions({ path, node, typed, hasGroup });
  const interaction = new PrefixInteraction({ message, member, commandName, options });

  try {
    await command.execute(interaction);
  } catch (err) {
    if (err instanceof PrefixDeliveryError) return; // user was already told their DMs are closed
    console.error(`Error running prefix command ${commandName}:`, err);
    const text = '❌ There was an error executing that command.';
    try {
      if (interaction.deferred || interaction.replied) await interaction.editReply(text);
      else await interaction.reply(text);
    } catch {
      /* nothing more we can do */
    }
  }
}

module.exports = { handlePrefixMessage };
