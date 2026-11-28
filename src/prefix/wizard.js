// The interactive form used when a prefix command is missing information
// (or when the user types a trailing "?").
//
//   * Dropdown menus pick a subcommand, a choice, yes/no, a user, a role or a channel.
//   * Text and numbers are typed into a pop-up form (Discord forms hold up to 5 fields,
//     so bigger commands get a second form).
//   * Files are uploaded as the next message (in DMs for private files like backups).
//
// Discord only allows a pop-up form in response to a button/menu click - never directly
// from a chat message - so the form opens from an "Open form" button. That's the closest
// possible equivalent of typing "/command" on desktop.
//
// Only the person who typed the command can use the form. Everything is cleaned up
// when finished, cancelled or after 5 idle minutes.

const crypto = require('crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
  RoleSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  MentionableSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  EmbedBuilder,
} = require('discord.js');
const { T, subNodes, leafOptions, hasSubs, findChild, optionKind } = require('./schema');
const { coerceOne } = require('./resolve');
const { PREFIX, FORM_TIMEOUT_MS, privateInputsFor } = require('./config');

const MAX_PICKS = 4; // a message can hold 5 rows of components; one is for the buttons
const MAX_FIELDS = 5; // Discord limit per pop-up form
const MAX_MODAL_TEXT = 4000; // Discord limit per form field

// ---------------------------------------------------------------- inbox

// Collects every click / form submission for ONE wizard, from the right person only.
function createInbox(client, token, userId, timeoutMs) {
  const queue = [];
  let wake = null;
  let timer = null;
  let open = true;

  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      open = false;
      if (wake) {
        const w = wake;
        wake = null;
        w(null);
      }
    }, timeoutMs);
  };

  const listener = (i) => {
    if (!open || typeof i.customId !== 'string' || !i.customId.startsWith(`pf:${token}:`)) return;
    if (i.user.id !== userId) {
      i.reply({ content: '🔒 This form belongs to someone else.', flags: 64 }).catch(() => {});
      return;
    }
    arm();
    if (wake) {
      const w = wake;
      wake = null;
      w(i);
    } else {
      queue.push(i);
    }
  };

  client.on('interactionCreate', listener);
  arm();

  return {
    next: () =>
      new Promise((resolve) => {
        if (queue.length) return resolve(queue.shift());
        if (!open) return resolve(null);
        wake = resolve;
      }),
    close: () => {
      open = false;
      clearTimeout(timer);
      client.off('interactionCreate', listener);
    },
  };
}

// ---------------------------------------------------------------- display helpers

const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function displayValue(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (v.user) return v.user.tag || v.user.username || String(v.user.id);
    if (v.role) return `@${v.role.name}`;
    if (v.name && v.url) return v.name; // attachment
    if (v.name) return v.type === 0 || v.type === undefined ? `#${v.name}` : `@${v.name}`;
  }
  return String(v);
}

const isLongText = (opt) =>
  opt.type === T.STRING &&
  ((opt.max_length && opt.max_length > 300) ||
    /(^|-)(body|message|text|content|notes?|reason|description|template)s?($|-)/i.test(opt.name));

const byRequiredFirst = (a, b) => Number(Boolean(b.required)) - Number(Boolean(a.required));

// ---------------------------------------------------------------- wizard

/**
 * @param {object} p
 * @param {import('discord.js').Message} p.message  the user's prefix message
 * @param {object} p.command
 * @param {object} p.json      command.data.toJSON()
 * @param {object} p.start     { path, node, typed, raw, wantForm }
 * @returns {Promise<{ path: string[], node: object, typed: object } | null>} null = cancelled / timed out
 */
async function runWizard({ message, command, json, start }) {
  const userId = message.author.id;
  const guild = message.guild;
  const commandName = command.data.name;
  const token = crypto.randomBytes(4).toString('hex');

  const state = {
    path: [...start.path],
    node: start.node,
    typed: { ...start.typed },
    raw: { ...start.raw },
    wantForm: Boolean(start.wantForm),
    offered: new Set(),
    openFields: [],
    notice: null,
  };

  let modalCounter = 0;

  // ---- what still needs asking for the current subcommand ----
  function plan() {
    const opts = leafOptions(state.node);
    const privateSet = privateInputsFor(commandName, state.path);
    const need = (o) => (state.wantForm ? !state.offered.has(o.name) : !(o.name in state.typed) && !state.offered.has(o.name));

    const picks = opts
      .filter((o) => optionKind(o) === 'pick' && (state.wantForm || !(o.name in state.typed)))
      .sort(byRequiredFirst)
      .slice(0, MAX_PICKS);
    const texts = opts.filter((o) => optionKind(o) === 'text' && need(o)).sort(byRequiredFirst);
    const attach = opts.filter((o) => optionKind(o) === 'attachment' && o.required && !(o.name in state.typed));

    const requiredPickMissing = opts.some((o) => optionKind(o) === 'pick' && o.required && !(o.name in state.typed));
    const requiredTextMissing = opts.some((o) => optionKind(o) === 'text' && o.required && !(o.name in state.typed));
    return { opts, privateSet, picks, texts, attach, requiredPickMissing, requiredTextMissing };
  }

  // ---- building the message ----
  const row = (...components) => new ActionRowBuilder().addComponents(...components);

  const cancelButton = () =>
    new ButtonBuilder().setCustomId(`pf:${token}:cancel`).setLabel('Cancel').setStyle(ButtonStyle.Secondary);

  function pickComponent(opt) {
    const id = `pf:${token}:pick:${opt.name}`;
    const placeholder = truncate(`${opt.name}${opt.required ? '' : ' (optional)'} — ${opt.description || ''}`, 150);
    const current = state.typed[opt.name];

    if (opt.type === T.USER) return new UserSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder);
    if (opt.type === T.ROLE) return new RoleSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder);
    if (opt.type === T.MENTIONABLE) return new MentionableSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder);
    if (opt.type === T.CHANNEL) {
      const menu = new ChannelSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder);
      if (opt.channel_types && opt.channel_types.length) menu.setChannelTypes(opt.channel_types);
      return menu;
    }

    const choices =
      opt.type === T.BOOLEAN
        ? [
            { name: 'Yes', value: true },
            { name: 'No', value: false },
          ]
        : opt.choices;
    return new StringSelectMenuBuilder()
      .setCustomId(id)
      .setPlaceholder(placeholder)
      .addOptions(
        choices.slice(0, 25).map((c) => ({
          label: truncate(String(c.name), 100),
          value: truncate(String(c.value), 100),
          default: current !== undefined && String(current) === String(c.value),
        }))
      );
  }

  function render() {
    // Page 1: choose a subcommand
    if (hasSubs(state.node)) {
      const embed = new EmbedBuilder()
        .setTitle(`📝 ${PREFIX}${commandName}${state.path.length ? ' ' + state.path.join(' ') : ''}`)
        .setDescription('What would you like to do?')
        .setColor(0x5865f2)
        .setFooter({ text: 'Only you can use this form' });
      const menu = new StringSelectMenuBuilder()
        .setCustomId(`pf:${token}:sub`)
        .setPlaceholder('Choose an action…')
        .addOptions(
          subNodes(state.node)
            .slice(0, 25)
            .map((s) => ({
              label: truncate(s.name, 100),
              value: s.name,
              description: truncate(s.description || '—', 100),
            }))
        );
      return { embeds: [embed], components: [row(menu), row(cancelButton())] };
    }

    // Page 2: fill in the options
    const p = plan();
    const lines = p.opts.map((o) => {
      const v = state.typed[o.name];
      const set = v !== undefined;
      const icon = set ? '✅' : o.required ? '❌' : '➖';
      const shown = set ? (p.privateSet.has(o.name) ? '🔒 hidden' : '`' + truncate(displayValue(v), 60) + '`') : '';
      return `${icon} **${o.name}**${o.required ? '' : ' *(optional)*'} ${shown}`.trim();
    });
    const embed = new EmbedBuilder()
      .setTitle(`📝 ${PREFIX}${commandName}${state.path.length ? ' ' + state.path.join(' ') : ''}`)
      .setDescription(lines.length ? lines.join('\n') : 'Nothing else is needed.')
      .setColor(0x5865f2)
      .setFooter({ text: 'Only you can use this form • expires after 5 idle minutes' });
    if (p.privateSet.size) {
      embed.addFields({ name: '🔒 Private', value: 'What you type into the form stays hidden from the channel.' });
    }
    if (state.notice) embed.addFields({ name: '⚠️ Please fix', value: truncate(state.notice, 1000) });

    const components = p.picks.map((o) => row(pickComponent(o)));
    const buttons = [];
    if (p.texts.length) {
      const total = Math.ceil(p.texts.length / MAX_FIELDS);
      buttons.push(
        new ButtonBuilder()
          .setCustomId(`pf:${token}:go`)
          .setLabel(total > 1 ? `Open form (${total} pages)` : 'Open form')
          .setEmoji('📝')
          .setStyle(ButtonStyle.Primary)
          .setDisabled(p.requiredPickMissing)
      );
      if (!p.requiredPickMissing && !p.requiredTextMissing) {
        buttons.push(new ButtonBuilder().setCustomId(`pf:${token}:run`).setLabel('Run now').setEmoji('▶️').setStyle(ButtonStyle.Success));
      }
    } else {
      buttons.push(
        new ButtonBuilder()
          .setCustomId(`pf:${token}:run`)
          .setLabel('Run')
          .setEmoji('▶️')
          .setStyle(ButtonStyle.Success)
          .setDisabled(p.requiredPickMissing)
      );
    }
    buttons.push(cancelButton());
    components.push(row(...buttons));
    return { embeds: [embed], components };
  }

  function buildModal(fields) {
    const title = truncate(`${PREFIX}${commandName}${state.path.length ? ' ' + state.path.join(' ') : ''}`, 45);
    const modal = new ModalBuilder().setCustomId(`pf:${token}:modal:${modalCounter++}`).setTitle(title);
    for (const opt of fields) {
      const maxLen = Math.min(opt.max_length || MAX_MODAL_TEXT, MAX_MODAL_TEXT);
      const isNum = opt.type === T.INTEGER || opt.type === T.NUMBER;
      const input = new TextInputBuilder()
        .setCustomId(opt.name)
        .setLabel(truncate(opt.name.replace(/[-_]/g, ' '), 45))
        .setStyle(isLongText(opt) ? TextInputStyle.Paragraph : TextInputStyle.Short)
        .setRequired(Boolean(opt.required))
        .setPlaceholder(truncate((opt.description || '') + (isNum ? ' (number)' : ''), 100))
        .setMaxLength(maxLen);
      if (opt.min_length) input.setMinLength(Math.min(opt.min_length, maxLen));
      const prefill = state.raw[opt.name];
      if (prefill) input.setValue(truncate(String(prefill), maxLen));
      modal.addComponents(row(input));
    }
    return modal;
  }

  // ---- reading answers ----
  async function pickValue(opt, i) {
    switch (opt.type) {
      case T.USER: {
        const user = i.users?.first();
        if (!user) return undefined;
        const member = i.members?.first() || (await guild.members.fetch(user.id).catch(() => null));
        return { user, member };
      }
      case T.ROLE: {
        const r = i.roles?.first();
        return r ? guild.roles.cache.get(r.id) || r : undefined;
      }
      case T.CHANNEL: {
        const c = i.channels?.first();
        if (!c) return undefined;
        return guild.channels.cache.get(c.id) || (await guild.channels.fetch(c.id).catch(() => c));
      }
      case T.MENTIONABLE: {
        const r = i.roles?.first();
        if (r) return { role: guild.roles.cache.get(r.id) || r };
        const user = i.users?.first();
        if (!user) return undefined;
        return { user, member: i.members?.first() || null };
      }
      case T.BOOLEAN:
        return i.values[0] === 'true';
      default: {
        const choice = (opt.choices || []).find((c) => String(c.value) === i.values[0]);
        if (!choice) return undefined;
        return opt.type === T.STRING ? String(choice.value) : Number(choice.value);
      }
    }
  }

  async function readModal(i) {
    const errors = [];
    for (const opt of state.openFields) {
      let text = '';
      try {
        text = i.fields.getTextInputValue(opt.name) || '';
      } catch {
        text = '';
      }
      if (text.trim() === '') {
        delete state.typed[opt.name];
        delete state.raw[opt.name];
        if (!opt.required) state.offered.add(opt.name);
        else errors.push(`\`${opt.name}\` is required`);
        continue;
      }
      state.raw[opt.name] = text;
      const res = await coerceOne(opt, text, { guild, client: message.client });
      if (res.error) {
        errors.push(res.error);
        delete state.typed[opt.name];
      } else {
        state.typed[opt.name] = res.value;
        state.offered.add(opt.name);
      }
    }
    state.notice = errors.length ? errors.join('\n') : null;
  }

  // ---- talking to Discord ----
  let prompt;
  try {
    prompt = await message.reply({ ...render(), allowedMentions: { repliedUser: false } });
  } catch (err) {
    if (err.code === 10008) prompt = await message.channel.send(render()).catch(() => null);
    if (!prompt) return null;
  }

  async function updateView(i) {
    try {
      await i.update(render());
    } catch {
      await i.deferUpdate().catch(() => {});
      await prompt.edit(render()).catch(() => {});
    }
  }

  const finish = async (i) => {
    if (i) await i.deferUpdate().catch(() => {});
    await prompt.delete().catch(() => {});
  };

  async function collectFile(opt, isPrivate) {
    const label = `\`${opt.name}\``;
    let channel = message.channel;
    if (isPrivate) {
      try {
        channel = await message.author.createDM();
        await channel.send(
          `📎 Please upload the file for ${label} here as your next message (within 5 minutes). ` +
            `This is a private chat, so nobody else can see it.`
        );
      } catch {
        await message
          .reply({ content: "❌ I couldn't open a private chat with you. Allow DMs from server members and try again.", allowedMentions: { repliedUser: false } })
          .catch(() => {});
        return null;
      }
    } else {
      await prompt.edit({
        embeds: [new EmbedBuilder().setTitle('📎 Waiting for your file').setDescription(`Please upload the file for ${label} as your next message in this channel.`).setColor(0x5865f2)],
        components: [],
      }).catch(() => {});
    }
    const got = await channel
      .awaitMessages({ filter: (m) => m.author.id === userId && m.attachments.size > 0, max: 1, time: FORM_TIMEOUT_MS, errors: ['time'] })
      .catch(() => null);
    const file = got?.first()?.attachments?.first() || null;
    if (file && isPrivate) await channel.send('✅ Got it.').catch(() => {});
    return file;
  }

  // ---- finishing: collect any required files, clean up, hand the answers back ----
  async function finalize(i) {
    const p = plan();
    const result = () => ({ path: state.path, node: state.node, typed: state.typed });
    if (!p.attach.length) {
      await finish(i);
      return result();
    }
    if (i) await i.deferUpdate().catch(() => {});
    for (const opt of p.attach) {
      const isPrivate = p.privateSet.has(opt.name);
      if (isPrivate) {
        await prompt
          .edit({
            embeds: [new EmbedBuilder().setTitle('📎 Check your DMs').setDescription('I sent you a private message — upload the file there.').setColor(0x5865f2)],
            components: [],
          })
          .catch(() => {});
      }
      const file = await collectFile(opt, isPrivate);
      if (!file) {
        await prompt.edit({ content: '⌛ No file received — cancelled.', embeds: [], components: [] }).catch(() => {});
        setTimeout(() => prompt.delete().catch(() => {}), 15000);
        return null;
      }
      state.typed[opt.name] = file;
    }
    await prompt.delete().catch(() => {});
    return result();
  }

  // ---- main loop ----
  const inbox = createInbox(message.client, token, userId, FORM_TIMEOUT_MS);
  try {
    // Only a file is missing (e.g. "backup restore")? No form needed - go straight to asking for it.
    if (!hasSubs(state.node) && !state.wantForm) {
      const p0 = plan();
      if (!p0.picks.length && !p0.texts.length && p0.attach.length) return await finalize(null);
    }

    for (;;) {
      const i = await inbox.next();
      if (!i) {
        await prompt.edit({ content: '⌛ That form expired. Type the command again to start over.', embeds: [], components: [] }).catch(() => {});
        setTimeout(() => prompt.delete().catch(() => {}), 15000);
        return null;
      }

      const [, , kind, extra] = i.customId.split(':');

      if (kind === 'cancel') {
        await finish(i);
        return null;
      }

      if (kind === 'sub') {
        const child = findChild(state.node, i.values[0]);
        if (child) {
          state.path.push(child.name);
          state.node = child;
          state.notice = null;
          // Nothing left to ask (e.g. "stats", "status", "list") -> just run it.
          if (!hasSubs(child)) {
            const p = plan();
            if (!p.picks.length && !p.texts.length && !p.attach.length) {
              await finish(i);
              return { path: state.path, node: state.node, typed: state.typed };
            }
          }
        }
        await updateView(i);
        continue;
      }

      if (kind === 'pick') {
        const opt = leafOptions(state.node).find((o) => o.name === extra);
        if (opt) {
          const value = await pickValue(opt, i);
          if (value !== undefined) state.typed[opt.name] = value;
        }
        state.notice = null;
        await updateView(i);
        continue;
      }

      if (kind === 'go') {
        const p = plan();
        if (p.requiredPickMissing || !p.texts.length) {
          await updateView(i);
          continue;
        }
        state.openFields = p.texts.slice(0, MAX_FIELDS);
        try {
          await i.showModal(buildModal(state.openFields));
        } catch (err) {
          console.error('❌ Could not open the form:', err.message);
          await i.reply({ content: '❌ I could not open the form. Please try again.', flags: 64 }).catch(() => {});
        }
        continue;
      }

      if (kind === 'modal') {
        await readModal(i);
        const p = plan();
        // Everything required is in and there are no more form pages -> just run it.
        if (!state.notice && !p.requiredPickMissing && !p.requiredTextMissing && !p.texts.length) {
          return finalize(i);
        }
        await updateView(i);
        continue;
      }

      if (kind === 'run') {
        const p = plan();
        if (p.requiredPickMissing || p.requiredTextMissing) {
          state.notice = 'Please fill in everything marked ❌ first.';
          await updateView(i);
          continue;
        }
        return finalize(i);
      }
    }
  } finally {
    inbox.close();
  }
}

module.exports = { runWizard, createInbox };
