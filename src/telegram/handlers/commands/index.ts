import type { CommandSpec } from '../types.js';
import { startCommand, stopCommand, resetCommand } from './lifecycle.js';
import { modeCommand, addmodeCommand, deletemodeCommand, modedescCommand } from './modes.js';
import {
  introduceCommand,
  setfactCommand,
  factsCommand,
  clearfactsCommand,
  loreCommand,
  forgetCommand,
} from './facts.js';
import { sessionCommand } from './session.js';
import { brainCommand, debuglastCommand } from './debug.js';
import { projectCommand } from './project.js';
import { workCommand } from './work.js';
import { voiceCommand, transcribeCommand } from './voice.js';
import { playCommand, singCommand } from './music.js';
import { translateCommand } from './translate.js';
import {
  conversationtrackerCommand,
  autoengageCommand,
  autopostCommand,
  imageautopostCommand,
  linkmediaCommand,
} from './toggles.js';
import { dashboardCommand } from './dashboard.js';
import { agendaCommand } from './agenda.js';
import { mailCommand } from './mail.js';
import { newsCommand } from './news.js';
import { drawCommand, imageCommand } from './image.js';
import { videoCommand } from './video.js';
import { nsfwCommand } from './nsfw.js';
import { banCommand, unbanCommand } from './moderation.js';
import { usageCommand, languageCommand, tosCommand, helpCommand } from './misc.js';
import { approveCommand, unapproveCommand, approvedCommand } from './access.js';
import { profileCommand } from './profile.js';
import { visionCommand } from './vision.js';
import { capabilitiesCommand, learnCommand } from './capabilities.js';
import { communityCommand, socialstatusCommand } from './community.js';
import { botinfoCommand, modelsCommand, quotaCommand } from './systemInfo.js';
import { animeCommand, followCommand, followingCommand, unfollowCommand } from './anime.js';
import { adminCommand, adminsCommand, idCommand, unadminCommand } from './identity.js';
import { delCommand } from './del.js';
import { hallOfFameCommand } from './hallOfFame.js';
import { paroliereCommand } from './paroliere.js';
import { cruciverbaCommand } from './cruciverba.js';
import { gifCommand } from './gif.js';
import { registerCommandCatalog } from './aliases.js';

/** All command handlers (original parity + voice/traduci extras). */
export const commandHandlers: CommandSpec[] = [
  startCommand,
  stopCommand,
  delCommand,
  resetCommand,
  modeCommand,
  addmodeCommand,
  deletemodeCommand,
  modedescCommand,
  introduceCommand,
  setfactCommand,
  factsCommand,
  clearfactsCommand,
  loreCommand,
  sessionCommand,
  hallOfFameCommand,
  forgetCommand,
  conversationtrackerCommand,
  autoengageCommand,
  autopostCommand,
  imageautopostCommand,
  linkmediaCommand,
  dashboardCommand,
  agendaCommand,
  mailCommand,
  newsCommand,
  imageCommand,
  drawCommand,
  videoCommand,
  nsfwCommand,
  banCommand,
  unbanCommand,
  usageCommand,
  languageCommand,
  tosCommand,
  voiceCommand,
  transcribeCommand,
  workCommand,
  projectCommand,
  playCommand,
  singCommand,
  translateCommand,
  brainCommand,
  debuglastCommand,
  helpCommand,
  approveCommand,
  unapproveCommand,
  approvedCommand,
  profileCommand,
  visionCommand,
  capabilitiesCommand,
  learnCommand,
  communityCommand,
  socialstatusCommand,
  modelsCommand,
  quotaCommand,
  botinfoCommand,
  idCommand,
  adminCommand,
  unadminCommand,
  adminsCommand,
  animeCommand,
  followCommand,
  unfollowCommand,
  followingCommand,
  paroliereCommand,
  cruciverbaCommand,
  gifCommand,
];

// Validate the complete command/alias surface once, then publish the same catalog to /help.
registerCommandCatalog(commandHandlers);
