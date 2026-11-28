// PrefixInteraction: an object that looks like a slash-command interaction to the
// existing command files, but is backed by a normal chat message. That's what lets
// "/recruit" and "!recruit" run the exact same execute() function.
//
// The one real difference: slash commands can answer "only you can see this"
// (ephemeral). Normal messages can't, so private replies are sent to the user's DMs
// (or, if PREFIX_REPLY_MODE=channel, to the channel - except for sensitive commands).

const { REPLY_MODE, ALWAYS_PRIVATE_REPLY } = require('./config');

const EPHEMERAL_FLAG = 64;

// Thrown when a private reply can't be delivered (user has DMs closed). The runner
// treats it as "already explained to the user" and stays quiet.
class PrefixDeliveryError extends Error {
  constructor(message = 'Could not deliver a private reply.') {
    super(message);
    this.name = 'PrefixDeliveryError';
  }
}

function normalize(options) {
  const payload = typeof options === 'string' ? { content: options } : { ...(options || {}) };
  let ephemeral = Boolean(payload.ephemeral);
  const flags = payload.flags;
  let leftover;

  if (typeof flags === 'number') {
    if (flags & EPHEMERAL_FLAG) ephemeral = true;
    leftover = flags & ~EPHEMERAL_FLAG;
  } else if (Array.isArray(flags)) {
    if (flags.some((f) => f === EPHEMERAL_FLAG || f === 'Ephemeral')) ephemeral = true;
  } else if (flags && typeof flags.has === 'function') {
    if (flags.has(EPHEMERAL_FLAG)) ephemeral = true;
  }

  delete payload.ephemeral;
  delete payload.fetchReply;
  delete payload.withResponse;
  delete payload.flags;
  if (leftover) payload.flags = leftover;
  return { payload, ephemeral };
}

class PrefixInteraction {
  /**
   * @param {object} p
   * @param {import('discord.js').Message} p.message  the message that invoked the command
   * @param {import('discord.js').GuildMember} p.member
   * @param {string} p.commandName
   * @param {import('./options').PrefixOptions} p.options
   */
  constructor({ message, member, commandName, options }) {
    this.message = message;
    this.client = message.client;
    this.user = message.author;
    this.member = member;
    this.memberPermissions = member.permissions;
    this.guild = message.guild;
    this.guildId = message.guildId;
    this.channel = message.channel;
    this.channelId = message.channelId;
    this.commandName = commandName;
    this.options = options;
    this.id = message.id;
    this.createdTimestamp = message.createdTimestamp;
    this.isPrefixCommand = true;

    this.deferred = false;
    this.replied = false;
    this.ephemeral = null;

    this._original = null;
    this._placeholder = false;
    this._reacted = false;
    this._dmWarned = false;
    this._alwaysPrivate = ALWAYS_PRIVATE_REPLY.has(commandName);
  }

  // --- things commands (or discord.js helpers) may ask about ---
  isChatInputCommand() { return true; }
  isCommand() { return true; }
  isRepliable() { return true; }
  inGuild() { return true; }
  inCachedGuild() { return true; }
  isButton() { return false; }
  isModalSubmit() { return false; }
  isAnySelectMenu() { return false; }

  // --- replying ---
  async reply(options) {
    if (this.deferred || this.replied) {
      throw new Error('The reply to this interaction has already been sent or deferred.');
    }
    const { payload, ephemeral } = normalize(options);
    this.ephemeral = ephemeral;
    const sent = await this._deliver(payload, ephemeral);
    this._original = sent;
    this.replied = true;
    return sent;
  }

  async deferReply(options = {}) {
    if (this.deferred || this.replied) {
      throw new Error('The reply to this interaction has already been sent or deferred.');
    }
    const { ephemeral } = normalize(options);
    this.ephemeral = ephemeral;
    this.deferred = true;
    this._placeholder = true;
    this._original = await this._deliver({ content: '⏳ Working on it…' }, ephemeral);
    return this._original;
  }

  async editReply(options) {
    if (!this.deferred && !this.replied) {
      throw new Error('The reply to this interaction has not been sent or deferred.');
    }
    const { payload } = normalize(options);
    if (this._placeholder) {
      // First real answer replaces the "Working on it…" text.
      if (payload.content === undefined) payload.content = null;
      this._placeholder = false;
    }
    await this._original.edit(payload);
    this.replied = true;
    return this._original;
  }

  async followUp(options) {
    if (!this.deferred && !this.replied) {
      throw new Error('The reply to this interaction has not been sent or deferred.');
    }
    const { payload, ephemeral } = normalize(options);
    return this._deliver(payload, ephemeral);
  }

  async deleteReply() {
    if (this._original) await this._original.delete().catch(() => {});
  }

  async fetchReply() {
    return this._original;
  }

  async showModal() {
    throw new Error('Pop-up forms cannot be opened directly from a prefix command.');
  }

  // --- delivery ---
  async _deliver(payload, ephemeral) {
    const goPrivate = ephemeral && (REPLY_MODE === 'dm' || this._alwaysPrivate);
    return goPrivate ? this._sendPrivate(payload) : this._sendPublic(payload);
  }

  async _sendPublic(payload) {
    const body = { ...payload, allowedMentions: { repliedUser: false, ...(payload.allowedMentions || {}) } };
    try {
      return await this.message.reply(body);
    } catch (err) {
      // The user deleted their command message - just post normally.
      if (err.code === 10008 || err.code === 50035) return this.channel.send(payload);
      throw err;
    }
  }

  async _sendPrivate(payload) {
    try {
      const sent = await this.user.send(payload);
      if (!this._reacted) {
        this._reacted = true;
        Promise.resolve(this.message.react('📬')).catch(() => {});
      }
      return sent;
    } catch (err) {
      if (err.code === 50007) {
        if (!this._dmWarned) {
          this._dmWarned = true;
          await this.message
            .reply({
              content:
                "❌ I couldn't send you a private message. Please allow DMs from server members " +
                '(Server menu → Privacy Settings → Direct Messages), then try again.',
              allowedMentions: { repliedUser: false },
            })
            .catch(() => {});
        }
        throw new PrefixDeliveryError();
      }
      throw err;
    }
  }
}

module.exports = { PrefixInteraction, PrefixDeliveryError, normalize };
