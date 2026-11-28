// Stand-in for discord.js's CommandInteractionOptionResolver (interaction.options).
// Gives existing commands the same getString / getUser / getSubcommand ... methods,
// filled from a prefix message (or the pop-up form) instead of a slash command.

const { T, leafOptions } = require('./schema');

class PrefixOptions {
  /**
   * @param {object} p
   * @param {string[]} p.path    e.g. ['template','create'] or ['set']
   * @param {object}   p.node    the leaf definition for that path
   * @param {object}   p.typed   option name -> value (see resolve.js)
   * @param {boolean}  p.hasGroup  whether path[0] is a subcommand GROUP
   */
  constructor({ path, node, typed, hasGroup }) {
    this._typed = typed;
    this._defs = new Map(leafOptions(node).map((o) => [o.name, o]));
    this._group = hasGroup ? path[0] : null;
    this._sub = path.length ? path[path.length - 1] : null;
  }

  getSubcommand(required = true) {
    if (!this._sub && required) throw new Error('No subcommand was selected.');
    return this._sub;
  }

  getSubcommandGroup(required = false) {
    if (!this._group && required) throw new Error('No subcommand group was selected.');
    return this._group;
  }

  _raw(name, required) {
    const v = this._typed[name];
    if (v === undefined || v === null) {
      if (required) throw new Error(`Required option "${name}" is missing.`);
      return null;
    }
    return v;
  }

  get(name, required = false) { return this._raw(name, required); }
  getString(name, required = false) { return this._raw(name, required); }
  getInteger(name, required = false) { return this._raw(name, required); }
  getNumber(name, required = false) { return this._raw(name, required); }
  getBoolean(name, required = false) { return this._raw(name, required); }
  getAttachment(name, required = false) { return this._raw(name, required); }
  getChannel(name, required = false) { return this._raw(name, required); }
  getRole(name, required = false) { return this._raw(name, required)?.role ?? this._raw(name, required); }

  getUser(name, required = false) {
    const v = this._raw(name, required);
    return v ? v.user ?? null : null;
  }

  getMember(name, required = false) {
    const v = this._raw(name, required);
    return v ? v.member ?? null : null;
  }

  getMentionable(name, required = false) {
    const v = this._raw(name, required);
    if (!v) return null;
    return v.role ?? v.member ?? v.user ?? null;
  }
}

module.exports = { PrefixOptions };
