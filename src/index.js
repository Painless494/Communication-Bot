// This is the file you run to start the bot: node src/index.js

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits, Partials, Collection } = require('discord.js');
const { syncCommands } = require('./commandRegistry');
const { startNewNationScanner } = require('./scheduler/newNationScanner');
const { startFollowUpScanner } = require('./scheduler/followUpScanner');
const { startAllianceExitScanner } = require('./scheduler/allianceExitScanner');
const { startApplicantScanner } = require('./scheduler/applicantScanner');
const { startEngagementScheduler } = require('./scheduler/engagementScanner');
const { startPersonalRecruitScanner } = require('./scheduler/personalRecruitScanner');
const { startCleanupScheduler } = require('./scheduler/cleanupScheduler');
const { PREFIX } = require('./prefix/config');

// Make sure required settings exist before we even try to start.
const required = ['DISCORD_TOKEN', 'DISCORD_CLIENT_ID', 'PNW_API_KEY'];
for (const key of required) {
  if (!process.env[key] || process.env[key].startsWith('paste_')) {
    console.error(`❌ Missing or unfilled setting: ${key}. Check your .env file.`);
    process.exit(1);
  }
}

// Load every command file in src/commands/ (shared by slash AND prefix commands)
const commands = new Collection();
const commandsPath = path.join(__dirname, 'commands');
const commandFiles = fs.readdirSync(commandsPath).filter((f) => f.endsWith('.js'));
for (const file of commandFiles) {
  const command = require(path.join(commandsPath, file));
  commands.set(command.data.name, command);
}

async function deployCommands() {
  const payload = [...commands.values()].map((cmd) => cmd.data.toJSON());
  try {
    await syncCommands({
      commands: payload,
      token: process.env.DISCORD_TOKEN,
      clientId: process.env.DISCORD_CLIENT_ID,
      guildId: process.env.DISCORD_GUILD_ID || null,
      force: process.env.FORCE_COMMAND_DEPLOY === 'true',
    });
  } catch (err) {
    // Never let a registration problem stop the bot's other features.
    console.error('⚠️ Failed to register slash commands:', err.message);
  }
}

// Builds a client. Prefix commands ("!command") need the privileged "Message Content"
// intent; if it isn't switched on in the Developer Portal we fall back to slash-only
// instead of letting the whole bot fail to start (see start() below).
function buildClient(withMessageContent) {
  const intents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.DirectMessages, // lets the bot read file uploads sent in private chats (e.g. /backup restore)
  ];
  if (withMessageContent) intents.push(GatewayIntentBits.MessageContent);

  const client = new Client({ intents, partials: [Partials.Channel] });
  client.commands = commands;
  client.prefixCommandsEnabled = withMessageContent;

  // Load every event file in src/events/
  const eventsPath = path.join(__dirname, 'events');
  for (const file of fs.readdirSync(eventsPath).filter((f) => f.endsWith('.js'))) {
    const event = require(path.join(eventsPath, file));
    if (event.once) {
      client.once(event.name, (...args) => event.execute(...args));
    } else {
      client.on(event.name, (...args) => event.execute(...args));
    }
  }

  client.once('clientReady', async () => {
    await deployCommands();

    startNewNationScanner(client);
    startFollowUpScanner(client);
    startAllianceExitScanner(client);
    startApplicantScanner(client);
    startEngagementScheduler(client);
    startPersonalRecruitScanner(client);
    startCleanupScheduler();

    if (client.prefixCommandsEnabled) {
      console.log(`✅ Prefix commands are ON — people can type ${PREFIX}help as well as /help.`);
    }
  });

  return client;
}

function isDisallowedIntents(err) {
  return err && (err.code === 'DisallowedIntents' || /disallowed intents|not enabled or whitelisted/i.test(String(err.message)));
}

async function start() {
  let client = buildClient(true);
  try {
    await client.login(process.env.DISCORD_TOKEN);
  } catch (err) {
    if (!isDisallowedIntents(err)) throw err;

    console.error(
      '\n⚠️  PREFIX COMMANDS ARE OFF: Discord refused the "Message Content" intent.\n' +
        '    To turn them on: Discord Developer Portal → your application → Bot →\n' +
        '    Privileged Gateway Intents → switch ON "Message Content Intent" → Save, then restart the bot.\n' +
        '    Starting now with slash commands only so nothing else breaks.\n'
    );
    try {
      client.destroy();
    } catch {
      /* ignore */
    }
    client = buildClient(false);
    await client.login(process.env.DISCORD_TOKEN);
  }
}

start().catch((err) => {
  console.error('❌ Could not log in to Discord:', err);
  process.exit(1);
});
