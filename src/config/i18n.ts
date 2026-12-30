/**
 * Localization for GoonersBot.
 *
 * Ports the original TelegramRPBot localizer mechanism (per-chat language, key lookup with
 * `{var}` interpolation, fallback to default language) but rebrands ALL copy to the
 * group-native GoonersBot / Gooners voice. The "⚡ lightning" theme and the old RP/Flagro
 * branding are gone.
 *
 * Italian is the default/primary language (DEFAULT_LANGUAGE=italian). English, Russian and Spanish
 * are provided too; the chat language is changeable at runtime with /language.
 */

import type { ResponseVariable, TrustedHtmlValue } from '../domain/types.js';

export type LanguageMap = Record<string, string>;
export type TranslationMap = Record<string, LanguageMap>;

const GITHUB_URL = 'https://github.com/0xfunboy/GoonersBot';

export const translations: TranslationMap = {
  // ---- command descriptions (shown in the Telegram command menu) ----
  start_description: {
    italian: 'Sveglia GoonersBot in questa chat',
    english: 'Wake GoonersBot up in this chat',
    russian: 'Разбудить GoonersBot в этом чате',
    spanish: 'Despierta a GoonersBot en este chat',
  },
  stop_description: {
    italian: 'Metti GoonersBot a nanna in questa chat',
    english: 'Put GoonersBot to sleep in this chat',
    russian: 'Усыпить GoonersBot в этом чате',
    spanish: 'Duerme a GoonersBot en este chat',
  },
  reset_description: {
    italian: 'Cancella la memoria della conversazione di questa chat',
    english: 'Wipe the conversation memory for this chat',
    russian: 'Очистить память разговора в этом чате',
    spanish: 'Borra la memoria de conversación de este chat',
  },
  mode_description: {
    italian: 'Scegli, ispeziona o modifica la modalità di GoonersBot',
    english: 'Pick, inspect, or edit GoonersBot mode',
    russian: 'Выбрать, посмотреть или изменить режим GoonersBot',
    spanish: 'Elige, inspecciona o edita el modo de GoonersBot',
  },
  addmode_description: {
    italian: 'Aggiungi una modalità custom a questa chat',
    english: 'Add a custom mode for this chat',
    russian: 'Добавить свой режим для этого чата',
    spanish: 'Agrega un modo personalizado a este chat',
  },
  deletemode_description: {
    italian: 'Elimina una modalità da questa chat',
    english: 'Delete a mode from this chat',
    russian: 'Удалить режим из этого чата',
    spanish: 'Elimina un modo de este chat',
  },
  modedesc_description: {
    italian: 'Mostra chi, quando e cosa è configurato in un mode',
    english: 'Show who configured a mode, when, and what it does',
    russian: 'Показать, кто, когда и что настроил в режиме',
    spanish: 'Muestra quién, cuándo y qué se configuró en un modo',
  },
  introduce_description: {
    italian: 'Dì a GoonersBot chi sei',
    english: 'Tell GoonersBot who you are',
    russian: 'Расскажи GoonersBot, кто ты',
    spanish: 'Dile a GoonersBot quién eres',
  },
  sessione_description: {
    italian: 'Gestisci la tua sessione senza storico in questo topic',
    english: 'Manage your history-free session in this topic',
    spanish: 'Gestiona tu sesión sin historial en este tema',
    russian: 'Управление сеансом без истории в этой теме',
  },
  session_usage: {
    italian: '/sessione privata · /sessione normale · /sessione stato',
    english: '/session private · /session normal · /session status',
    spanish: '/session private · /session normal · /session status',
    russian: '/session private · /session normal · /session status',
  },
  session_private: {
    italian:
      'Storico disattivato per te in questo topic. Rispondo solo al testo diretto, senza consultare o salvare conversazioni, profili e ricordi. Il modello riceve il testo corrente. Restano la preferenza, le ricevute tecniche e i conteggi di utilizzo. Telegram mantiene i messaggi nella chat. Per tornare alla modalità normale usa /sessione normale.',
    english:
      'History is off for you in this topic. I answer direct text only, without reading or saving conversations, profiles or memories. The model receives your current text. Settings, delivery receipts and usage counts remain. Telegram keeps messages in the chat. Use /session normal to resume.',
    spanish:
      'Historial desactivado solo para ti en este tema. Respondo al texto directo sin consultar ni guardar conversaciones, perfiles o recuerdos. El modelo recibe el texto actual. Quedan ajustes, recibos técnicos y consumo. Telegram mantiene los mensajes. Usa /session normal para volver.',
    russian:
      'История отключена для вас в этой теме. Модель получает только текущий текст. Диалоги, профили и память не используются и не сохраняются. Остаются настройки, технические квитанции и счётчики. Сообщения остаются в Telegram. Для возврата используйте /session normal.',
  },
  session_normal: {
    italian:
      'Modalità normale in questo topic. Le impostazioni della chat valgono per i prossimi messaggi. Per disattivare lo storico usa /sessione privata.',
    english:
      'Normal mode in this topic. Chat settings apply to future messages. Use /session private to turn history off.',
    spanish:
      'Modo normal en este tema. Los próximos mensajes seguirán la configuración del chat. Usa /session private para desactivar el historial.',
    russian: 'Обычный режим в этой теме. Для отключения истории используйте /session private.',
  },
  session_blocked: {
    italian:
      'In questa sessione senza storico rispondo solo al testo diretto. Per riattivare gli strumenti usa /sessione normale.',
    english:
      'This history-free session accepts direct text only. Use /session normal to enable tools.',
    spanish:
      'Esta sesión sin historial admite solo texto directo. Usa /session normal para activar herramientas.',
    russian:
      'В сеансе без истории доступен только прямой текст. Для включения инструментов используйте /session normal.',
  },
  session_unavailable: {
    italian: 'La preferenza non è cambiata. Verifica prima il consenso con /tos.',
    english: 'The setting was unchanged. Check your consent with /tos.',
    spanish: 'El ajuste no cambió. Confirma tu consentimiento con /tos.',
    russian: 'Настройка не изменилась. Проверьте согласие с помощью /tos.',
  },
  facts_usage: {
    italian: '/facts [@utente] [pagina]',
    english: '/facts [@user] [page]',
    spanish: '/facts [@usuario] [página]',
    russian: '/facts [@пользователь] [страница]',
  },
  facts_description: {
    italian: 'Mostra la tua memoria personale salvata',
    english: 'Show your stored personal memory',
    russian: 'Показать сохранённую личную память',
    spanish: 'Muestra tu memoria personal guardada',
  },
  clearfacts_description: {
    italian: 'Cancella i fatti di un Gooner',
    english: 'Clear facts for a Gooner',
    russian: 'Очистить факты о пользователе',
    spanish: 'Borra los datos de un Gooner',
  },
  usage_description: {
    italian: 'Mostra il tuo utilizzo e i limiti',
    english: 'Show your usage and limits',
    russian: 'Показать использование и лимиты',
    spanish: 'Muestra tu uso y límites',
  },
  profile_description: {
    italian: 'Mostra o imposta il piano quote del gruppo',
    english: 'Show or set the group quota plan',
    russian: 'Показать или установить план квот группы',
    spanish: 'Muestra o configura el plan de cuotas del grupo',
  },
  groupplan_description: {
    italian: 'Alias di /profile per il piano del gruppo',
    english: 'Alias of /profile for the group plan',
    russian: 'Псевдоним /profile для плана группы',
    spanish: 'Alias de /profile para el plan del grupo',
  },
  groupquota_description: {
    italian: 'Alias di /profile per le quote del gruppo',
    english: 'Alias of /profile for the group quotas',
    russian: 'Псевдоним /profile для квот группы',
    spanish: 'Alias de /profile para las cuotas del grupo',
  },
  language_description: {
    italian: 'Imposta la lingua della chat',
    english: 'Set the chat language',
    russian: 'Установить язык чата',
    spanish: 'Configura el idioma del chat',
  },
  terms_description: {
    italian: "Vedi i termini d'uso e il tuo stato di accettazione",
    english: 'View terms of use and your acceptance state',
    russian: 'Посмотреть условия использования и статус',
    spanish: 'Ver términos de uso y tu estado de aceptación',
  },
  tos_description: {
    italian: "Firma o revoca i termini d'uso",
    english: 'Sign or revoke the terms of service',
    russian: 'Принять или отозвать условия использования',
    spanish: 'Firma o revoca los términos de servicio',
  },
  conversationtracker_description: {
    italian: 'Attiva/disattiva il tracking della conversazione',
    english: 'Toggle conversation tracking',
    russian: 'Включить/выключить отслеживание разговора',
    spanish: 'Activa/desactiva el seguimiento de la conversación',
  },
  autoengage_description: {
    italian: 'Attiva/disattiva le risposte passive',
    english: 'Toggle passive replies for this chat',
    russian: 'Включить/выключить пассивные ответы',
    spanish: 'Activa/desactiva las respuestas pasivas',
  },
  vision_description: {
    italian: 'analizza una foto o video',
    english: 'analyze a photo or video',
    russian: 'анализ фото или видео',
    spanish: 'analizar una foto o video',
  },
  autopost_description: {
    italian: 'Attiva/disattiva i post autonomi di news in questa chat',
    english: 'Toggle autonomous news posts in this chat',
    russian: 'Включить/выключить автономные новости в этом чате',
    spanish: 'Activa/desactiva las noticias autónomas en este chat',
  },
  autopost_turned_on: {
    italian: 'Autopost news ON. Ogni tanto porto qualcosa di fresco.',
    english: "Autonomous news posts ON. I'll drop fresh picks now and then.",
    russian: 'Автопосты новостей ВКЛ. Буду иногда приносить свежие новости.',
    spanish: 'Noticias autónomas ON. Traeré novedades de vez en cuando.',
  },
  autopost_turned_off: {
    italian: 'Autopost news OFF.',
    english: 'Autonomous news posts OFF.',
    russian: 'Автопосты новостей ВЫКЛ.',
    spanish: 'Noticias autónomas OFF.',
  },
  imageautopost_description: {
    italian: 'Attiva/disattiva la generazione autonoma di immagini in questa chat',
    english: 'Toggle autonomous generated-image posts in this chat',
    russian: 'Включить/выключить автогенерацию картинок в этом чате',
    spanish: 'Activa/desactiva la generación autónoma de imágenes en este chat',
  },
  image_autopost_turned_on: {
    italian: 'Autopost immagini generate ON.',
    english: 'Autonomous generated-image posts ON.',
    russian: 'Автопосты сгенерированных картинок ВКЛ.',
    spanish: 'Imágenes generadas autónomas ON.',
  },
  image_autopost_turned_off: {
    italian: 'Autopost immagini generate OFF.',
    english: 'Autonomous generated-image posts OFF.',
    russian: 'Автопосты сгенерированных картинок ВЫКЛ.',
    spanish: 'Imágenes generadas autónomas OFF.',
  },
  linkmedia_description: {
    italian: 'Attiva/disattiva il re-upload automatico dei link media in questa chat',
    english: 'Toggle automatic rehosting of media links in this chat',
    russian: 'Включить/выключить авто-перезалив медиа-ссылок в этом чате',
    spanish: 'Activa/desactiva la resubida automática de enlaces multimedia en este chat',
  },
  linkmedia_turned_on: {
    italian: 'Rehost link ON. Mi pappo i vostri link e ve li ricarico qua.',
    english: 'Link rehost ON. I eat your links and spit them back as attachments.',
    russian: 'Перезалив ссылок ВКЛ.',
    spanish: 'Resubida de enlaces ON. Me como vuestros enlaces y os los devuelvo aquí.',
  },
  linkmedia_turned_off: {
    italian: 'Rehost link OFF. Arrangiatevi con le anteprime di merda.',
    english: 'Link rehost OFF. Enjoy your crappy previews.',
    russian: 'Перезалив ссылок ВЫКЛ.',
    spanish: 'Resubida de enlaces OFF. Disfrutad de vuestras previsualizaciones de mierda.',
  },
  news_unavailable: {
    italian: 'Niente news adesso, le fonti fanno i capricci. Riprova.',
    english: 'No news right now, the sources are being little shits. Try again.',
    russian: 'Сейчас новостей нет, источники капризничают. Попробуй снова.',
    spanish: 'No hay noticias ahora, las fuentes están dando guerra. Inténtalo de nuevo.',
  },
  pannello_description: {
    italian: 'Funzioni e quote della chat',
    english: 'Chat features and limits',
    russian: 'Функции и лимиты чата',
    spanish: 'Funciones y límites del chat',
  },
  posta_description: {
    italian: 'Conferma o annulla una bozza privata',
    english: 'Confirm or discard a private draft',
    russian: 'Подтверждение черновика',
    spanish: 'Confirma o cancela un borrador privado',
  },
  agenda_description: {
    italian: 'Promemoria personali e calendario',
    english: 'Personal reminders and calendar',
    russian: 'Личные напоминания и календарь',
    spanish: 'Calendario y recordatorios personales',
  },
  news_description: {
    italian: 'Pubblica subito una news corrente con fonte',
    english: 'Post a current news item with its source now',
    russian: 'Опубликовать актуальную новость с источником',
    spanish: 'Publica ahora una noticia actual con su fuente',
  },
  genera_description: {
    italian: "Genera un'immagine originale dal prompt",
    english: 'Generate an original image from a prompt',
    russian: 'Создать оригинальное изображение по описанию',
    spanish: 'Genera una imagen original a partir de un prompt',
  },
  disegna_description: {
    italian: 'Genera un’illustrazione con profilo manga',
    english: 'Generate an illustration with the manga profile',
    russian: 'Создать иллюстрацию в манга-профиле',
    spanish: 'Genera una ilustración con perfil manga',
  },
  ban_description: {
    italian: 'Banna un Gooner (solo admin)',
    english: 'Ban a Gooner (admin only)',
    russian: 'Забанить пользователя (только админ)',
    spanish: 'Banea a un Gooner (solo admin)',
  },
  unban_description: {
    italian: 'Sbanna un Gooner (solo admin)',
    english: 'Unban a Gooner (admin only)',
    russian: 'Разбанить пользователя (только админ)',
    spanish: 'Desbanea a un Gooner (solo admin)',
  },
  nsfw_description: {
    italian: 'Routing modello NSFW: off | base | smart (admin)',
    english: 'NSFW model routing: off | base | smart (admin)',
    russian: 'Режим NSFW-модели: off | base | smart (админ)',
    spanish: 'Enrutado del modelo NSFW: off | base | smart (admin)',
  },
  help_description: {
    italian: 'Guida completa dei comandi (IT/EN/ES)',
    english: 'Complete command reference (IT/EN/ES)',
    russian: 'Полный справочник команд (IT/EN/ES)',
    spanish: 'Guía completa de comandos (IT/EN/ES)',
  },
  id_description: {
    italian: 'Mostra Telegram ID e identità dell’utente/reply target',
    english: 'Show Telegram ID and identity for you/replied user',
    russian: 'Показать Telegram ID пользователя или автора ответа',
    spanish: 'Muestra Telegram ID e identidad del usuario citado',
  },
  admin_description: {
    italian: 'Promuove un bot admin persistendo il Telegram user ID',
    english: 'Promote a bot admin using the immutable Telegram user ID',
    russian: 'Назначить админа бота по неизменяемому Telegram ID',
    spanish: 'Promueve un admin del bot usando el Telegram user ID',
  },
  unadmin_description: {
    italian: 'Revoca una grant bot-admin runtime per Telegram ID',
    english: 'Revoke a runtime bot-admin grant by Telegram ID',
    russian: 'Отозвать runtime-права админа бота по Telegram ID',
    spanish: 'Revoca un permiso runtime de admin del bot por Telegram ID',
  },
  admins_description: {
    italian: 'Elenca root admin e grant runtime del bot',
    english: 'List root admins and runtime bot-admin grants',
    russian: 'Показать root-админов и runtime-права админов бота',
    spanish: 'Lista root admins y permisos runtime del bot',
  },
  capabilities_description: {
    italian: 'Elenca le capacità dinamiche installate',
    english: 'List installed dynamic capabilities',
    russian: 'Показать установленные динамические возможности',
    spanish: 'Lista las capacidades dinámicas instaladas',
  },
  follow_description: {
    italian: 'Avvisi quando un nuovo episodio è disponibile',
    english: 'Get told when a new episode becomes available',
    russian: 'Уведомления о доступности новых серий',
    spanish: 'Avisos cuando haya un nuevo episodio disponible',
  },
  unfollow_description: {
    italian: 'Smetti di seguire',
    english: 'Stop following',
    russian: 'Перестать следить за сериалом',
    spanish: 'Deja de seguir',
  },
  following_description: {
    italian: 'Serie seguite qui',
    english: 'Series followed here',
    russian: 'Отслеживаемые сериалы',
    spanish: 'Series seguidas aquí',
  },
  anime_description: {
    italian: 'Uscite di un anime',
    english: 'Anime release status',
    russian: 'Статус выхода аниме',
    spanish: 'Estado de estreno',
  },
  paroliere_description: {
    italian: 'Gioco del Paroliere con banco AI e classifica',
    english: 'Paroliere word puzzle game with leaderboard',
    russian: 'Словесная игра Парольере с таблицей лидеров',
    spanish: 'Juego de palabras Paroliere con clasificación',
  },
  cruciverba_description: {
    italian: 'Cruciverba AI con griglia JPG e classifica',
    english: 'AI crossword puzzle with JPG grid and leaderboard',
    russian: 'Кроссворд ИИ с JPG-сеткой и таблицей лидеров',
    spanish: 'Crucigrama IA con cuadrícula JPG y clasificación',
  },
  gif_description: {
    italian: 'Cerca GIF o converte media in GIF',
    english: 'Search GIFs or convert media to GIF',
    russian: 'Поиск GIF или конвертация медиа в GIF',
    spanish: 'Buscar GIFs o convertir medios a GIF',
  },
  follow_usage: {
    italian: 'Uso: <code>/follow &lt;titolo&gt;</code> — es. <code>/follow Chainsmoker Cat</code>',
    english:
      'Usage: <code>/follow &lt;title&gt;</code> — e.g. <code>/follow Chainsmoker Cat</code>',
    russian: 'Использование: <code>/follow &lt;название&gt;</code>',
    spanish: 'Uso: <code>/follow &lt;título&gt;</code>',
  },
  unfollow_usage: {
    italian: 'Uso: <code>/unfollow &lt;titolo&gt;</code>',
    english: 'Usage: <code>/unfollow &lt;title&gt;</code>',
    russian: 'Использование: <code>/unfollow &lt;название&gt;</code>',
    spanish: 'Uso: <code>/unfollow &lt;título&gt;</code>',
  },
  anime_usage: {
    italian: 'Uso: <code>/anime &lt;titolo&gt;</code>',
    english: 'Usage: <code>/anime &lt;title&gt;</code>',
    russian: 'Использование: <code>/anime &lt;название&gt;</code>',
    spanish: 'Uso: <code>/anime &lt;título&gt;</code>',
  },
  anime_disabled: {
    italian: 'Il catalogo anime non è attivo su questa istanza.',
    english: 'The anime catalog is not enabled on this instance.',
    russian: 'Каталог аниме не включён в этой инсталляции.',
    spanish: 'El catálogo de anime no está activo en esta instancia.',
  },
  follow_created: {
    italian: '✅ Seguo <b>{series}</b>. Vi avviso qui quando esce un episodio nuovo.',
    english: '✅ Following <b>{series}</b>. I will post here when a new episode airs.',
    russian: '✅ Слежу за <b>{series}</b>. Сообщу здесь о новой серии.',
    spanish: '✅ Siguiendo <b>{series}</b>. Aviso aquí cuando salga un episodio nuevo.',
  },
  follow_already: {
    italian: 'Già seguita: <b>{series}</b>. Niente doppioni.',
    english: 'Already following <b>{series}</b>. No duplicate created.',
    russian: 'Уже слежу за <b>{series}</b>.',
    spanish: 'Ya la sigo: <b>{series}</b>.',
  },
  follow_ambiguous: {
    italian:
      'Più serie corrispondono a "<b>{title}</b>". Ripeti con il titolo esatto:\n{candidates}',
    english: 'Several series match "<b>{title}</b>". Repeat with the exact title:\n{candidates}',
    russian: 'Несколько сериалов подходят под "<b>{title}</b>":\n{candidates}',
    spanish: 'Varias series coinciden con "<b>{title}</b>":\n{candidates}',
  },
  follow_not_found: {
    italian: 'Nessuna serie trovata per "<b>{title}</b>".',
    english: 'No series found for "<b>{title}</b>".',
    russian: 'Сериал "<b>{title}</b>" не найден.',
    spanish: 'No encuentro ninguna serie para "<b>{title}</b>".',
  },
  follow_limit: {
    italian: 'Questa chat ha raggiunto il limite di serie seguite.',
    english: 'This chat has reached its follow limit.',
    russian: 'Достигнут лимит отслеживаемых сериалов.',
    spanish: 'Este chat alcanzó el límite de series seguidas.',
  },
  unfollow_done: {
    italian: 'Smesso di seguire <b>{series}</b>.',
    english: 'Stopped following <b>{series}</b>.',
    russian: 'Больше не слежу за <b>{series}</b>.',
    spanish: 'Dejé de seguir <b>{series}</b>.',
  },
  unfollow_not_following: {
    italian: 'Questa chat non seguiva "<b>{title}</b>".',
    english: 'This chat was not following "<b>{title}</b>".',
    russian: 'Этот чат не следил за "<b>{title}</b>".',
    spanish: 'Este chat no seguía "<b>{title}</b>".',
  },
  following_empty: {
    italian: 'Questa chat non segue nessuna serie. Usa <code>/follow &lt;titolo&gt;</code>.',
    english: 'This chat follows no series yet. Use <code>/follow &lt;title&gt;</code>.',
    russian: 'Этот чат пока ни за чем не следит. <code>/follow &lt;название&gt;</code>',
    spanish: 'Este chat no sigue ninguna serie. Usa <code>/follow &lt;título&gt;</code>.',
  },
  following_list: {
    italian: '<b>Serie seguite ({count})</b>\n{series}',
    english: '<b>Followed series ({count})</b>\n{series}',
    russian: '<b>Отслеживаемые сериалы ({count})</b>\n{series}',
    spanish: '<b>Series seguidas ({count})</b>\n{series}',
  },
  anime_not_found: {
    italian: 'Non trovo "<b>{title}</b>" nel catalogo.',
    english: 'I cannot find "<b>{title}</b>" in the catalog.',
    russian: 'Не нахожу "<b>{title}</b>" в каталоге.',
    spanish: 'No encuentro "<b>{title}</b>" en el catálogo.',
  },
  learn_description: {
    italian: 'Ricerca o sviluppa una capacità revisionabile (bot admin)',
    english: 'Research or develop a reviewable capability (bot admin)',
    russian: 'Исследовать или разработать проверяемую возможность (админ бота)',
    spanish: 'Investiga o desarrolla una capacidad revisable (admin del bot)',
  },
  community_description: {
    italian: 'Mostra quanto conosco la community, senza dati privati',
    english: 'Show community-awareness coverage without private data',
    russian: 'Показать знание сообщества без приватных данных',
    spanish: 'Muestra el conocimiento de la comunidad sin datos privados',
  },
  socialstatus_description: {
    italian: 'Diagnostica la memoria sociale del gruppo (admin)',
    english: 'Inspect group social-memory health (admin)',
    russian: 'Проверить социальную память группы (админ)',
    spanish: 'Diagnostica la memoria social del grupo (admin)',
  },
  models_description: {
    italian:
      'Mostra catalogo live, permessi e quote residue di GemRouter più i ruoli configurati, senza endpoint o segreti',
    english:
      'Show live GemRouter catalog, permissions, and remaining quotas plus configured roles, without endpoints or secrets',
    russian:
      'Показать живой каталог GemRouter, права и остаток квот плюс настроенные роли без адресов и секретов',
    spanish:
      'Muestra catálogo en vivo, permisos y cuotas restantes de GemRouter más roles configurados sin endpoints ni secretos',
  },
  quota_description: {
    italian: 'Mostra quote e consumi interni correnti senza usare un turno LLM',
    english: 'Show current internal quotas without spending an LLM turn',
    russian: 'Показать внутренние квоты без расхода LLM-запроса',
    spanish: 'Muestra cuotas internas sin gastar un turno LLM',
  },
  botinfo_description: {
    italian: 'Mostra identità e tecnologia pubblica del bot',
    english: 'Show the bot’s public identity and technology',
    russian: 'Показать публичную информацию о боте и технологии',
    spanish: 'Muestra la identidad y tecnología pública del bot',
  },
  default_command_description: {
    italian: 'Un comando di GoonersBot',
    english: 'A GoonersBot command',
    russian: 'Команда GoonersBot',
    spanish: 'Un comando de GoonersBot',
  },
  dm_info: {
    italian:
      "🔞 Sono un bot NSFW riservato alle community private approvate, solo su richiesta. Vuoi aggiungermi alla tua community? Scrivi a {admin_handle} in privato per l'approvazione (mandagli l'ID della chat). Qui in DM non genero e non rispondo finché tu o la tua chat non siete approvati.",
    english:
      '🔞 I am an NSFW bot, reserved for approved private communities, by request only. Want me in your community? DM {admin_handle} for approval (send them the chat ID). Here in DM I will not generate or reply until you or your chat are approved.',
    russian:
      '🔞 Я NSFW-бот только для одобренных приватных сообществ, по запросу. Хочешь добавить меня? Напиши {admin_handle} в личку для одобрения (пришли ID чата). В личке я не отвечаю, пока ты или чат не одобрены.',
    spanish:
      '🔞 Soy un bot NSFW reservado a comunidades privadas aprobadas, solo por solicitud. ¿Me quieres en tu comunidad? Escribe a {admin_handle} en privado para la aprobación (envíale el ID del chat). Aquí en DM no genero ni respondo hasta que tú o tu chat estéis aprobados.',
  },
  approval_required: {
    italian:
      "⛔ Non sei approvato. Bot per community private su richiesta: scrivi a {admin_handle} per l'approvazione.",
    english:
      '⛔ You are not approved. Private-community bot, by request: DM {admin_handle} for approval.',
    russian:
      '⛔ Ты не одобрен. Бот для приватных сообществ по запросу: напиши {admin_handle} для одобрения.',
    spanish:
      '⛔ No estás aprobado. Bot para comunidades privadas por solicitud: escribe a {admin_handle} para la aprobación.',
  },
  approve_description: {
    italian: 'Approva una chat o un utente (admin). In gruppo senza id approva la chat corrente',
    english: 'Approve a chat or user (admin). In a group with no id, approves the current chat',
    russian: 'Одобрить чат или пользователя (админ). В группе без id одобряет текущий чат',
    spanish: 'Aprueba un chat o usuario (admin). En un grupo sin id aprueba el chat actual',
  },
  unapprove_description: {
    italian: "Revoca l'approvazione di una chat o utente (admin)",
    english: 'Revoke approval for a chat or user (admin)',
    russian: 'Отозвать одобрение чата или пользователя (админ)',
    spanish: 'Revoca la aprobación de un chat o usuario (admin)',
  },
  approved_description: {
    italian: 'Elenca chat e utenti approvati (admin)',
    english: 'List approved chats and users (admin)',
    russian: 'Список одобренных чатов и пользователей (админ)',
    spanish: 'Lista de chats y usuarios aprobados (admin)',
  },
  approve_done: {
    italian: '✅ Approvato: {target}',
    english: '✅ Approved: {target}',
    russian: '✅ Одобрено: {target}',
    spanish: '✅ Aprobado: {target}',
  },
  unapprove_done: {
    italian: '🗑️ Approvazione revocata: {target}',
    english: '🗑️ Approval revoked: {target}',
    russian: '🗑️ Одобрение отозвано: {target}',
    spanish: '🗑️ Aprobación revocada: {target}',
  },
  approve_not_found: {
    italian: 'Non era approvato: {target}',
    english: 'Was not approved: {target}',
    russian: 'Не было одобрено: {target}',
    spanish: 'No estaba aprobado: {target}',
  },
  approve_usage: {
    italian:
      'Uso: /approve &lt;id&gt; (id negativo = chat, positivo = utente), oppure /approve in un gruppo per approvarlo.',
    english:
      'Usage: /approve &lt;id&gt; (negative = chat, positive = user), or /approve inside a group to approve it.',
    russian:
      'Использование: /approve &lt;id&gt; (отрицательный = чат, положительный = пользователь) или /approve в группе.',
    spanish:
      'Uso: /approve &lt;id&gt; (negativo = chat, positivo = usuario), o /approve dentro de un grupo para aprobarlo.',
  },
  setfact_description: {
    italian: 'Inserisci lore manuale (solo admin)',
    english: 'Manually insert lore (admin only)',
    russian: 'Вручную добавить лор (только админ)',
    spanish: 'Inserta lore manualmente (solo admin)',
  },
  lore_description: {
    italian: 'Mostra la lore top del gruppo',
    english: 'Show the top group lore',
    russian: 'Показать топ-лор группы',
    spanish: 'Muestra la lore principal del grupo',
  },
  forget_description: {
    italian: 'Dimentica un pezzo di lore (rispondi al messaggio)',
    english: 'Forget a piece of lore (reply to the message)',
    russian: 'Забыть кусок лора (ответом на сообщение)',
    spanish: 'Olvida un trozo de lore (responde al mensaje)',
  },
  brain_description: {
    italian: 'Mostra l’ultimo ragionamento (admin)',
    english: 'Show the last brain turn (admin)',
    russian: 'Показать последний ход мозга (админ)',
    spanish: 'Muestra el último turno del cerebro (admin)',
  },
  debuglast_description: {
    italian: 'Dump JSON dell’ultimo turno (admin)',
    english: 'JSON dump of the last turn (admin)',
    russian: 'JSON-дамп последнего хода (админ)',
    spanish: 'Volcado JSON del último turno (admin)',
  },
  progetto_description: {
    italian: 'Organizza riferimenti a messaggi, file e risultati in questo topic',
    english: 'Organize references to messages, files and results in this topic',
    spanish: 'Organiza referencias a mensajes, archivos y resultados en este tema',
    russian: 'Сохраняйте ссылки на сообщения, файлы и результаты в этой теме',
  },
  lavori_description: {
    italian: 'Controlla i tuoi lavori in background in questa conversazione',
    english: 'Manage your background tasks in this conversation',
    russian: 'Управление вашими фоновыми задачами в этом чате',
    spanish: 'Gestiona tus tareas en segundo plano en esta conversación',
  },
  trascrivi_description: {
    italian: 'Trascrivi un vocale, audio o video in risposta. Alias /stt',
    english: 'Reply to a voice note, audio or video to transcribe it. Alias /stt',
    russian: 'Ответь на аудио или видео для расшифровки. Команда /stt',
    spanish: 'Responde a un audio o vídeo para transcribirlo. Alias /stt',
  },
  stt_missing: {
    italian: 'Rispondi con /trascrivi a un vocale, audio o video.',
    english: 'Reply to a voice note, audio or video with /transcribe.',
    russian: 'Ответь на аудио или видео командой /stt.',
    spanish: 'Responde a un audio o vídeo con /stt.',
  },
  stt_usage: {
    italian:
      'Usa /trascrivi in risposta a un audio. Puoi indicare it, en, es, pt, ru, uk o auto e aggiungere txt, srt, vtt o un istante come 02:15.',
    english:
      'Reply with /transcribe. Optionally specify it, en, es, pt, ru, uk or auto and add txt, srt, vtt or a timestamp such as 02:15.',
    russian:
      'Ответь командой /stt и добавь язык (it, en, es, pt, ru, uk, auto), txt, srt, vtt или время, например 02:15.',
    spanish:
      'Responde con /stt. Indica it, en, es, pt, ru, uk o auto y añade txt, srt, vtt o un instante como 02:15.',
  },
  stt_no_speech: {
    italian: 'Non rilevo parlato.',
    english: 'I could not detect speech.',
    russian: 'Речь не обнаружена.',
    spanish: 'No detecto voz.',
  },
  stt_remote_forbidden: {
    italian: 'La trascrizione remota è disponibile solo in privato sui tuoi vocali originali.',
    english:
      'Remote transcription is available in private chat only for your own original voice notes.',
    russian:
      'Удалённое распознавание доступно только для своих исходных голосовых сообщений в личном чате.',
    spanish:
      'La transcripción remota solo funciona en privado con tus propios mensajes de voz originales.',
  },
  stt_too_large: {
    italian: 'Il file supera il limite di analisi di 20 MiB. Invia un estratto più breve.',
    english: 'This file exceeds the 20 MiB analysis limit. Send a shorter clip.',
    russian: 'Файл превышает лимит в 20 МиБ. Отправь короткий фрагмент.',
    spanish: 'El archivo supera el límite de 20 MiB. Envía un fragmento más corto.',
  },
  stt_download: {
    italian: 'Non sono riuscito a scaricare questo file. Prova a inviarlo di nuovo.',
    english: 'The file could not be downloaded. Please resend it.',
    russian: 'Не удалось скачать файл. Отправь его ещё раз.',
    spanish: 'No puedo descargar el archivo. Vuelve a enviarlo.',
  },
  stt_language: {
    italian:
      'Il modello locale per questa lingua non è installato. Se il rilevamento è sbagliato, indica la lingua con /stt it, /stt en o /stt es.',
    english:
      'This language is unavailable locally. If detection was incorrect, try /stt en, /stt it or /stt es.',
    spanish:
      'Este idioma no está disponible en local. Si la detección falló, prueba /stt es, /stt it o /stt en.',
    russian:
      'Локальная модель этого языка не установлена. Если язык определён неверно, укажи его командой /stt it, /stt en или /stt es.',
  },
  stt_format: {
    italian: 'Formato audio non leggibile. Prova un file OGG, WAV o MP3.',
    english: 'Unsupported audio format. Try OGG, WAV or MP3.',
    russian: 'Неподдерживаемый формат. Попробуй OGG, WAV или MP3.',
    spanish: 'Formato incompatible. Prueba OGG, WAV o MP3.',
  },
  stt_empty_file: {
    italian: 'Il file è vuoto.',
    english: 'This file is empty.',
    russian: 'Файл пуст.',
    spanish: 'El archivo está vacío.',
  },
  stt_remote_unavailable: {
    italian: 'Il motore remoto non è disponibile. Prova /trascrivi in locale.',
    english: 'Remote speech recognition is unavailable. Try local /transcribe.',
    russian: 'Удалённое распознавание недоступно. Попробуй локальное /stt.',
    spanish: 'El motor remoto no está disponible. Prueba /stt en local.',
  },
  stt_unavailable: {
    italian: 'La trascrizione locale non è disponibile. Controlla /capabilities.',
    english: 'Local transcription is unavailable. Check /capabilities.',
    russian: 'Локальная расшифровка недоступна. Проверь /capabilities.',
    spanish: 'La transcripción local no está disponible. Consulta /capabilities.',
  },
  stt_queue_disabled: {
    italian: 'La coda audio non è attiva in questa chat. Prova con un vocale fino a 30 secondi.',
    english: 'Long audio processing is disabled here. Try a voice note of up to 30 seconds.',
    russian: 'Обработка длинных аудио отключена. Пришли голосовое до 30 секунд.',
    spanish: 'La cola de audio está desactivada. Prueba con una nota de voz de hasta 30 segundos.',
  },
  stt_queued: {
    italian:
      'Trascrizione locale in coda. Limite di 20 MiB. Il lavoro e i salvataggi scadono entro un’ora.',
    english:
      'Local transcription queued. The limit is 20 MiB. Work and checkpoints expire within an hour.',
    russian:
      'Локальная расшифровка в очереди. Лимит 20 МиБ. Задача и контрольные точки хранятся до часа.',
    spanish:
      'Transcripción local en cola. Límite de 20 MiB. La tarea y los avances caducan en una hora.',
  },
  stt_duplicate: {
    italian: 'Questa richiesta è già stata presa in carico.',
    english: 'This request has already been registered.',
    russian: 'Этот запрос уже принят.',
    spanish: 'Esta solicitud ya se ha registrado.',
  },
  stt_stop: {
    italian: 'Annulla',
    english: 'Cancel',
    russian: 'Отменить',
    spanish: 'Cancelar',
  },
  stt_progress: {
    italian: 'Trascrizione in corso. Elaborati {seconds} secondi.',
    english: 'Transcribing. Processed {seconds} seconds.',
    russian: 'Расшифровка. Обработано {seconds} сек.',
    spanish: 'Transcribiendo. Se han procesado {seconds} segundos.',
  },
  stt_done: {
    italian: 'Trascrizione inviata.',
    english: 'Transcript sent.',
    russian: 'Расшифровка отправлена.',
    spanish: 'Transcripción enviada.',
  },
  stt_quota: {
    italian: 'Limite di utilizzo raggiunto. Trascrizione annullata.',
    english: 'Usage limit reached. Transcription cancelled.',
    russian: 'Лимит исчерпан. Расшифровка отменена.',
    spanish: 'Límite alcanzado. Transcripción cancelada.',
  },
  stt_inactive: {
    italian: 'Questa trascrizione non è attiva o non ti appartiene.',
    english: 'This transcription has ended or belongs to someone else.',
    russian: 'Эта задача завершена или принадлежит другому пользователю.',
    spanish: 'Esta tarea ha finalizado o pertenece a otra persona.',
  },
  stt_cancelled: {
    italian: 'Trascrizione annullata.',
    english: 'Transcription cancelled.',
    russian: 'Расшифровка отменена.',
    spanish: 'Transcripción cancelada.',
  },
  stt_revoked: {
    italian: 'La trascrizione richiede il consenso attivo dei partecipanti coinvolti.',
    english: 'Transcription requires current consent from the participants involved.',
    russian: 'Для расшифровки требуется согласие участников.',
    spanish: 'La transcripción requiere el consentimiento vigente de los participantes.',
  },
  stt_timeout: {
    italian: 'Tempo esaurito. Prova con un estratto più breve.',
    english: 'The transcription timed out. Try a shorter clip.',
    russian: 'Время истекло. Попробуй более короткий отрывок.',
    spanish: 'Se agotó el tiempo. Prueba un fragmento más corto.',
  },
  stt_delivery_unknown: {
    italian: 'Consegna della trascrizione non confermata. Controlla la chat prima di riprovare.',
    english: 'Transcript delivery is unconfirmed. Check the chat before trying again.',
    russian: 'Доставка расшифровки не подтверждена. Проверь чат перед повторной попыткой.',
    spanish:
      'No se confirmó la entrega de la transcripción. Revisa el chat antes de volver a intentarlo.',
  },
  stt_delivery_check: {
    italian: '⚠️ Consegna da verificare',
    english: '⚠️ Check delivery',
    russian: '⚠️ Проверь доставку',
    spanish: '⚠️ Verifica la entrega',
  },
  stt_delivery_failed: {
    italian: 'Non ho potuto consegnare la trascrizione. Riprova sul messaggio originale.',
    english: 'Could not deliver the transcript. Try again on the original message.',
    russian: 'Не удалось доставить расшифровку. Повтори запрос на исходном сообщении.',
    spanish: 'No se pudo entregar la transcripción. Repite la solicitud en el mensaje original.',
  },
  stt_failed: {
    italian: 'Trascrizione non riuscita. Riprova tra poco.',
    english: 'Transcription failed. Try again shortly.',
    russian: 'Ошибка расшифровки. Попробуй позже.',
    spanish: 'La transcripción falló. Vuelve a intentarlo en breve.',
  },
  stt_untimed: {
    italian: 'Il motore non ha fornito tempi utilizzabili. Puoi usare /trascrivi txt.',
    english: 'The engine did not provide usable timestamps. Try /transcribe txt.',
    russian: 'Нет отметок времени. Попробуй /stt txt.',
    spanish: 'No hay marcas de tiempo disponibles. Prueba /stt txt.',
  },
  stt_gap: {
    italian: 'Non ho trovato parlato in quel punto.',
    english: 'No speech found at that point.',
    russian: 'В указанное время речь не обнаружена.',
    spanish: 'No hay voz en ese punto.',
  },
  voice_description: {
    italian: 'Trasforma in vocale l’ultimo messaggio (o quello in reply)',
    english: 'Turn the last message (or the replied one) into a voice note',
    russian: 'Озвучить последнее сообщение (или то, на которое отвечаешь)',
    spanish: 'Convierte en nota de voz el último mensaje (o el citado)',
  },
  voice_unavailable: {
    italian: 'Il TTS non è configurato su questo backend.',
    english: 'TTS is not configured on this backend.',
    russian: 'TTS не настроен на этом бэкенде.',
    spanish: 'El TTS no está configurado en este backend.',
  },
  voice_excluded: {
    italian:
      'Non posso leggere il messaggio citato. Rispondi a un testo accessibile in questo argomento.',
    english: 'I cannot read the quoted message. Reply to an accessible text in this topic.',
    russian: 'Не могу озвучить это сообщение. Ответь на доступный текст в этой теме.',
    spanish: 'No puedo leer el mensaje citado. Responde a un texto accesible en este tema.',
  },
  voice_none: {
    italian: 'Non trovo un messaggio da trasformare in vocale.',
    english: "Can't find a message to voice.",
    russian: 'Не нахожу сообщение для озвучки.',
    spanish: 'No encuentro un mensaje para convertir en voz.',
  },
  voice_requires_assembly: {
    italian:
      'Per leggere questo testo per intero serve FFmpeg sul server. La lettura non è stata avviata.',
    english: 'Reading this entire text requires FFmpeg on the server. No audio was generated.',
    russian: 'Для чтения всего текста нужен FFmpeg на сервере. Аудио не создано.',
    spanish: 'Para leer el texto completo se necesita FFmpeg en el servidor. No se generó audio.',
  },
  voice_failed: {
    italian: 'La sintesi vocale è andata a male. Riprova.',
    english: 'Voice synthesis broke. Try again.',
    russian: 'Синтез речи сломался. Попробуй снова.',
    spanish: 'La síntesis de voz falló. Inténtalo de nuevo.',
  },
  play_description: {
    italian: 'Cerca un brano su YouTube e lo manda come vocale (es. /play despacito)',
    english: 'Search YouTube for a track and send it as a voice note (e.g. /play despacito)',
    russian: 'Найти трек на YouTube и прислать голосовым (напр. /play despacito)',
    spanish: 'Busca una canción en YouTube y la envía como nota de voz (p. ej. /play despacito)',
  },
  sing_description: {
    italian: 'Come /play: ti canta un brano da YouTube (es. /sing piccola kitty)',
    english: 'Like /play: sings you a YouTube track (e.g. /sing piccola kitty)',
    russian: 'Как /play: споёт трек с YouTube (напр. /sing piccola kitty)',
    spanish: 'Como /play: te canta una canción de YouTube (p. ej. /sing piccola kitty)',
  },
  music_unavailable: {
    italian: 'Il modulo musica non è configurato (manca yt-dlp o ffmpeg).',
    english: 'The music module is not configured (yt-dlp or ffmpeg missing).',
    russian: 'Музыкальный модуль не настроен (нет yt-dlp или ffmpeg).',
    spanish: 'El módulo de música no está configurado (falta yt-dlp o ffmpeg).',
  },
  music_none: {
    italian: 'E cosa ti suono, il silenzio? Dimmi un titolo: /play &lt;brano&gt;.',
    english: 'And what do I play, silence? Give me a title: /play &lt;track&gt;.',
    russian: 'И что мне играть, тишину? Назови трек: /play &lt;название&gt;.',
    spanish: '¿Y qué te toco, el silencio? Dime un título: /play &lt;canción&gt;.',
  },
  music_not_found: {
    italian: 'Non ho trovato un cazzo per "{query}". Prova con un altro titolo.',
    english: 'Found jack shit for "{query}". Try another title.',
    russian: 'Ни хрена не нашёл по "{query}". Попробуй другое название.',
    spanish: 'No encontré una mierda para "{query}". Prueba con otro título.',
  },
  music_truncated: {
    italian: 'taglio ai primi {minutes} min',
    english: 'trimmed to the first {minutes} min',
    russian: 'обрезано до первых {minutes} мин',
    spanish: 'recortado a los primeros {minutes} min',
  },
  translate_description: {
    italian: 'Traduci il messaggio in reply nella lingua indicata (es. /translate spagnolo)',
    english: 'Translate the replied message into the given language (e.g. /translate spanish)',
    russian: 'Перевести сообщение из реплая на указанный язык (напр. /translate russian)',
    spanish: 'Traduce el mensaje citado al idioma indicado (p. ej. /translate español)',
  },
  translate_usage: {
    italian:
      'Usalo in risposta a un messaggio: /translate &lt;lingua&gt; (es. "/translate spagnolo").',
    english:
      'Use it as a reply to a message: /translate &lt;language&gt; (e.g. "/translate spanish").',
    russian:
      'Используй в ответ на сообщение: /translate &lt;язык&gt; (напр. "/translate russian").',
    spanish:
      'Úsalo respondiendo a un mensaje: /translate &lt;idioma&gt; (p. ej. "/translate español").',
  },
  translate_no_target: {
    italian: 'In che lingua? Es: "/translate spagnolo" o "/translate in inglese".',
    english: 'Into which language? E.g. "/translate spanish" or "/translate to english".',
    russian: 'На какой язык? Напр.: "/translate spanish" или "/translate in english".',
    spanish: '¿A qué idioma? Ej: "/translate español" o "/translate al inglés".',
  },
  translate_nothing: {
    italian: 'Non trovo il testo del messaggio a cui rispondi.',
    english: "Can't find the text of the message you're replying to.",
    russian: 'Не нахожу текст сообщения, на которое ты отвечаешь.',
    spanish: 'No encuentro el texto del mensaje al que respondes.',
  },
  translate_failed: {
    italian: 'Traduzione fallita. Riprova.',
    english: 'Translation failed. Try again.',
    russian: 'Перевод не удался. Попробуй снова.',
    spanish: 'La traducción falló. Inténtalo de nuevo.',
  },

  // ---- responses ----
  start_done: {
    italian: 'GoonersBot è sveglio. Apri /pannello per le impostazioni e /help per i comandi.',
    english: 'GoonersBot is awake. Open /panel for settings or /help for commands.',
    russian: 'GoonersBot проснулся. Погнали. 🍳',
    spanish: 'GoonersBot está despierto. Usa /panel para los ajustes y /help para los comandos.',
  },
  stop_done: {
    italian: 'GoonersBot va in stand-by. Chiamami quando ti serve di nuovo il caos.',
    english: 'GoonersBot going dark. Ping me when you need chaos again.',
    russian: 'GoonersBot уходит в тень. Зовите, когда снова понадобится хаос.',
    spanish: 'GoonersBot se apaga. Llámame cuando quieras caos otra vez.',
  },
  reset_done: {
    italian: 'Memoria cancellata. Tabula rasa, e tu chi sei.',
    english: 'Memory wiped. Clean slate, who dis.',
    russian: 'Память очищена. Чистый лист, кто это вообще.',
    spanish: 'Memoria borrada. Borrón y cuenta nueva, ¿quién eres?',
  },
  choose_mode: {
    italian: 'Scegli una modalità:',
    english: 'Pick a mode:',
    russian: 'Выбери режим:',
    spanish: 'Elige un modo:',
  },
  choose_mode_to_delete: {
    italian: 'Quale modalità faccio fuori?',
    english: 'Which mode should I nuke?',
    russian: 'Какой режим удалить?',
    spanish: '¿Qué modo elimino?',
  },
  mode_set: {
    italian: 'Ora giro in modalità {mode_name}.',
    english: 'Now running in {mode_name}.',
    russian: 'Теперь работаю в режиме {mode_name}.',
    spanish: 'Ahora en modo {mode_name}.',
  },
  mode_added: {
    italian: 'Modalità {mode_name} aggiunta.',
    english: 'Mode {mode_name} locked in.',
    russian: 'Режим {mode_name} добавлен.',
    spanish: 'Modo {mode_name} agregado.',
  },
  mode_deleted: {
    italian: 'Modalità {mode_name} eliminata.',
    english: 'Mode {mode_name} deleted.',
    russian: 'Режим {mode_name} удалён.',
    spanish: 'Modo {mode_name} eliminado.',
  },
  inappropriate_mode: {
    italian: 'Quella modalità no. Prova qualcosa che non ci faccia bannare.',
    english: "That mode's a no. Try something that won't get us banned.",
    russian: 'Такой режим - нет. Попробуй что-то поспокойнее.',
    spanish: 'Ese modo no. Prueba con algo que no nos banee.',
  },
  invalid_mode_args: {
    italian: 'Uso: /addmode &lt;descrizione&gt;',
    english: 'Usage: /addmode &lt;description&gt;',
    russian: 'Использование: /addmode &lt;описание&gt;',
    spanish: 'Uso: /addmode &lt;descripción&gt;',
  },
  mode_admin_only: {
    italian: 'Solo gli admin possono modificare le modalità della chat.',
    english: 'Only admins can edit chat modes.',
    russian: 'Редактировать режимы чата могут только админы.',
    spanish: 'Solo los admins pueden editar los modos del chat.',
  },
  mode_edit_usage: {
    italian:
      'Uso: /mode edit &lt;nome&gt; | &lt;nuove istruzioni&gt;\nPuoi usare anche : o a capo dopo il nome, e [nsfw] o [sfw] all’inizio delle istruzioni.',
    english:
      'Usage: /mode edit &lt;name&gt; | &lt;new instructions&gt;\nYou can also separate with : or a newline, and prepend [nsfw] or [sfw].',
    russian:
      'Использование: /mode edit &lt;имя&gt; | &lt;новые инструкции&gt;\nМожно также разделить : или переносом строки и добавить [nsfw] или [sfw].',
    spanish:
      'Uso: /mode edit &lt;nombre&gt; | &lt;nuevas instrucciones&gt;\nTambién puedes usar : o salto de línea tras el nombre, y [nsfw] o [sfw] al principio.',
  },
  mode_not_found: {
    italian: 'Modalità «{mode_name}» non trovata. Usa /mode list per vedere quelle disponibili.',
    english: 'Mode “{mode_name}” not found. Use /mode list to see available modes.',
    russian: 'Режим «{mode_name}» не найден. Используй /mode list, чтобы увидеть доступные.',
    spanish: 'Modo «{mode_name}» no encontrado. Usa /mode list para ver los disponibles.',
  },
  mode_builtin_readonly: {
    italian:
      'La modalità {mode_name} è built-in e non si può modificare. Creane una custom con /addmode.',
    english:
      '{mode_name} is a built-in mode and cannot be edited. Create a custom one with /addmode.',
    russian: 'Режим {mode_name} встроенный и не редактируется. Создай свой через /addmode.',
    spanish:
      'El modo {mode_name} es integrado y no se puede editar. Crea uno personalizado con /addmode.',
  },
  mode_updated: {
    italian: '✅ Modalità <b>{mode_name}</b> aggiornata{nsfw_badge}.\n\n{mode_description}',
    english: '✅ Mode <b>{mode_name}</b> updated{nsfw_badge}.\n\n{mode_description}',
    russian: '✅ Режим <b>{mode_name}</b> обновлён{nsfw_badge}.\n\n{mode_description}',
    spanish: '✅ Modo <b>{mode_name}</b> actualizado{nsfw_badge}.\n\n{mode_description}',
  },
  mode_details: {
    italian: '🎭 <b>{mode_name}</b>{badges}\n\n{mode_description}{edit_hint}',
    english: '🎭 <b>{mode_name}</b>{badges}\n\n{mode_description}{edit_hint}',
    russian: '🎭 <b>{mode_name}</b>{badges}\n\n{mode_description}{edit_hint}',
    spanish: '🎭 <b>{mode_name}</b>{badges}\n\n{mode_description}{edit_hint}',
  },
  modes_list: {
    italian:
      '🎭 <b>Modalità della chat</b>\n\n{modes_list}\n\nUsa /mode info &lt;nome&gt; per le istruzioni complete.',
    english:
      '🎭 <b>Chat modes</b>\n\n{modes_list}\n\nUse /mode info &lt;name&gt; for full instructions.',
    russian:
      '🎭 <b>Режимы чата</b>\n\n{modes_list}\n\nИспользуй /mode info &lt;имя&gt; для полных инструкций.',
    spanish:
      '🎭 <b>Modos del chat</b>\n\n{modes_list}\n\nUsa /mode info &lt;nombre&gt; para ver las instrucciones completas.',
  },
  mode_desc_report: {
    italian:
      '📋 <b>Scheda modalità · {mode_name}</b>{badges}\n\n{audit_lines}\n\n<b>Cosa è configurato:</b>\n{mode_description}',
    english:
      '📋 <b>Mode record · {mode_name}</b>{badges}\n\n{audit_lines}\n\n<b>Configured instructions:</b>\n{mode_description}',
    russian:
      '📋 <b>Паспорт режима · {mode_name}</b>{badges}\n\n{audit_lines}\n\n<b>Что настроено:</b>\n{mode_description}',
    spanish:
      '📋 <b>Ficha del modo · {mode_name}</b>{badges}\n\n{audit_lines}\n\n<b>Qué está configurado:</b>\n{mode_description}',
  },
  introduction_added: {
    italian: 'Segnato, {user_handle}. Benvenuto nella lore.',
    english: 'Noted, {user_handle}. Welcome to the lore.',
    russian: 'Записал, {user_handle}. Добро пожаловать в историю.',
    spanish: 'Anotado, {user_handle}. Bienvenido a la lore.',
  },
  inappropriate_introduction: {
    italian: 'Questa presentazione non la salvo. Tienila pulitina.',
    english: "Can't save that intro. Keep it clean-ish.",
    russian: 'Не могу сохранить такое представление.',
    spanish: 'No puedo guardar esa presentación.',
  },
  inappropriate_fact: {
    italian: 'Questo non lo salvo. Fatti sicuri e non inquietanti.',
    english: 'Not saving that one. Keep facts safe and non-creepy.',
    russian: 'Такой факт не сохраню.',
    spanish: 'Ese dato no lo guardo.',
  },
  user_facts: {
    italian: 'Cosa so di {user_handle}:\n- {facts}',
    english: 'What I know about {user_handle}:\n- {facts}',
    russian: 'Что я знаю о {user_handle}:\n- {facts}',
    spanish: 'Lo que sé de {user_handle}:\n- {facts}',
  },
  user_facts_empty: {
    italian: 'Non ho ancora niente su {user_handle}.',
    english: "I've got nothing on {user_handle} yet.",
    russian: 'Пока ничего нет о {user_handle}.',
    spanish: 'Aún no tengo nada de {user_handle}.',
  },
  facts_cleared: {
    italian: 'Lore su {user_handle} archiviata. Tabula rasa.',
    english: 'Lore about {user_handle} wiped.',
    russian: 'Лор о {user_handle} очищен.',
    spanish: 'Lore sobre {user_handle} borrada.',
  },
  setfact_added: {
    italian: 'Lore su {user_handle} incisa nella pietra.',
    english: 'Lore about {user_handle} carved in stone.',
    russian: 'Лор о {user_handle} высечен в камне.',
    spanish: 'Lore sobre {user_handle} grabada en piedra.',
  },
  setfact_usage: {
    italian: 'Uso: /setfact @handle &lt;testo&gt; oppure /setfact &lt;lore di gruppo&gt;',
    english: 'Usage: /setfact @handle &lt;text&gt; or /setfact &lt;group lore&gt;',
    russian: 'Использование: /setfact @handle &lt;текст&gt; или /setfact &lt;лор группы&gt;',
    spanish: 'Uso: /setfact @handle &lt;texto&gt; o /setfact &lt;lore de grupo&gt;',
  },
  lore_text: {
    italian: '📜 Lore del gruppo:\n{lore}',
    english: '📜 Group lore:\n{lore}',
    russian: '📜 Лор группы:\n{lore}',
    spanish: '📜 Lore del grupo:\n{lore}',
  },
  lore_empty: {
    italian: 'Ancora nessuna lore. Vivete di più e tornate.',
    english: 'No lore yet. Go live a little and come back.',
    russian: 'Пока нет лора. Поживите немного и вернитесь.',
    spanish: 'Aún no hay lore. Vivid un poco y volved.',
  },
  forget_done: {
    italian: 'Ricordo rimosso.',
    english: 'Memory removed.',
    spanish: 'Recuerdo eliminado.',
    russian: 'Воспоминание удалено.',
  },
  forget_none: {
    italian: 'Non trovo un ricordo eliminabile in questo topic.',
    english: 'No removable memory found in this topic.',
    spanish: 'No hay recuerdos que puedas borrar en este tema.',
    russian: 'В этой теме нет доступных для удаления воспоминаний.',
  },
  forget_usage: {
    italian:
      'Rispondi al tuo messaggio con /forget oppure usa /forget &lt;ID&gt; con un ID di /facts.',
    english: 'Reply to your message with /forget or use /forget &lt;ID&gt; with an ID from /facts.',
    spanish: 'Responde a tu mensaje con /forget o usa /forget &lt;ID&gt; con un ID de /facts.',
    russian:
      'Ответьте на своё сообщение командой /forget или укажите /forget &lt;ID&gt; из /facts.',
  },
  forget_forbidden: {
    italian: 'Puoi dimenticare solo i tuoi messaggi; per quelli altrui serve un admin.',
    english: 'You can only forget your own messages; an admin is required for someone else’s.',
    russian: 'Можно забыть только свои сообщения; для чужих нужен администратор.',
    spanish: 'Solo puedes olvidar tus mensajes; para los ajenos hace falta un admin.',
  },
  facts_forbidden: {
    italian: 'La memoria personale altrui la possono consultare solo gli admin.',
    english: 'Only admins can inspect someone else’s personal memory.',
    russian: 'Чужую личную память могут просматривать только администраторы.',
    spanish: 'Solo los admins pueden consultar la memoria personal de otra persona.',
  },
  clearfacts_forbidden: {
    italian: 'Solo gli admin possono cancellare i fatti di altri Gooner.',
    english: 'Only admins can clear facts about other Gooners.',
    russian: 'Только админы могут очищать чужие факты.',
    spanish: 'Solo los admins pueden borrar datos de otros Gooners.',
  },
  invalid_clearfacts_args: {
    italian: 'Uso: /clearfacts [@handle]',
    english: 'Usage: /clearfacts [@handle]',
    russian: 'Использование: /clearfacts [@handle]',
    spanish: 'Uso: /clearfacts [@handle]',
  },
  usage_text: {
    italian: 'Utilizzo di questo periodo: {this_month_usage} / {limit} punti.',
    english: 'Usage this period: {this_month_usage} / {limit} points.',
    russian: 'Использование за период: {this_month_usage} / {limit} очков.',
    spanish: 'Uso este periodo: {this_month_usage} / {limit} puntos.',
  },
  usage_limit_exceeded: {
    italian: '{user_handle}, hai raggiunto il limite ({usage_limit}). Datti una calmata.',
    english: '{user_handle}, you hit your usage limit ({usage_limit}). Cool down a bit.',
    russian: '{user_handle}, ты достиг лимита ({usage_limit}). Остынь немного.',
    spanish: '{user_handle}, llegaste a tu límite ({usage_limit}). Relájate un poco.',
  },
  group_quota_exceeded: {
    italian: 'Quota gruppo raggiunta ({reason}). Riprova {retry_when}.',
    english: 'Group quota reached ({reason}). Retry {retry_when}.',
    russian: 'Лимит группы достигнут ({reason}). Повтори {retry_when}.',
    spanish: 'Cuota del grupo alcanzada ({reason}). Reintenta {retry_when}.',
  },
  profile_group_only: {
    italian: 'Questo comando si usa in un gruppo.',
    english: 'This command can only be used in a group.',
    russian: 'Эта команда работает только в группе.',
    spanish: 'Este comando solo se puede usar en un grupo.',
  },
  profile_usage: {
    italian: 'Uso: /profile free | plus | pro',
    english: 'Usage: /profile free | plus | pro',
    russian: 'Использование: /profile free | plus | pro',
    spanish: 'Uso: /profile free | plus | pro',
  },
  profile_report: {
    italian:
      '{title}: {plan}\nConversazioni: {conversations_day}/{conversations_limit} oggi ({conversations_remaining} rimaste), {conversations_hour}/{conversations_hour_limit} ora ({conversations_hour_remaining} rimaste)\nToken LLM: {tokens}/{tokens_limit} oggi ({tokens_remaining} rimasti)\nWeb: {web}/{web_limit} ({web_remaining} rimaste) | pagine: {pages}/{pages_limit} ({pages_remaining} rimaste)\nNews: {news}/{news_limit} ({news_remaining} rimaste) | immagini: {images}/{images_limit} ({images_remaining} rimaste)\nMedia: {media}/{media_limit} ({media_remaining} rimasti), {media_mb}/{media_mb_limit} ({media_mb_remaining})\nPassive: {passive}/{passive_limit} ora ({passive_remaining} rimaste)\nAnti-flood: utente {user_burst}/min, chat {chat_burst}/min',
    english:
      '{title}: {plan}\nConversations: {conversations_day}/{conversations_limit} today ({conversations_remaining} left), {conversations_hour}/{conversations_hour_limit} this hour ({conversations_hour_remaining} left)\nLLM tokens: {tokens}/{tokens_limit} today ({tokens_remaining} left)\nWeb: {web}/{web_limit} ({web_remaining} left) | pages: {pages}/{pages_limit} ({pages_remaining} left)\nNews: {news}/{news_limit} ({news_remaining} left) | images: {images}/{images_limit} ({images_remaining} left)\nMedia: {media}/{media_limit} ({media_remaining} left), {media_mb}/{media_mb_limit} ({media_mb_remaining})\nPassive: {passive}/{passive_limit} this hour ({passive_remaining} left)\nAnti-flood: user {user_burst}/min, chat {chat_burst}/min',
    russian:
      '{title}: {plan}\nДиалоги: {conversations_day}/{conversations_limit} сегодня (осталось {conversations_remaining}), {conversations_hour}/{conversations_hour_limit} за час (осталось {conversations_hour_remaining})\nТокены LLM: {tokens}/{tokens_limit} сегодня (осталось {tokens_remaining})\nWeb: {web}/{web_limit} (осталось {web_remaining}) | страницы: {pages}/{pages_limit} (осталось {pages_remaining})\nНовости: {news}/{news_limit} (осталось {news_remaining}) | изображения: {images}/{images_limit} (осталось {images_remaining})\nМедиа: {media}/{media_limit} (осталось {media_remaining}), {media_mb}/{media_mb_limit} ({media_mb_remaining})\nПассивно: {passive}/{passive_limit} за час (осталось {passive_remaining})\nАнтифлуд: пользователь {user_burst}/мин, чат {chat_burst}/мин',
    spanish:
      '{title}: {plan}\nConversaciones: {conversations_day}/{conversations_limit} hoy ({conversations_remaining} restantes), {conversations_hour}/{conversations_hour_limit} esta hora ({conversations_hour_remaining} restantes)\nTokens LLM: {tokens}/{tokens_limit} hoy ({tokens_remaining} restantes)\nWeb: {web}/{web_limit} ({web_remaining} restantes) | páginas: {pages}/{pages_limit} ({pages_remaining} restantes)\nNoticias: {news}/{news_limit} ({news_remaining} restantes) | imágenes: {images}/{images_limit} ({images_remaining} restantes)\nMedia: {media}/{media_limit} ({media_remaining} restantes), {media_mb}/{media_mb_limit} ({media_mb_remaining})\nPasivas: {passive}/{passive_limit} esta hora ({passive_remaining} restantes)\nAntiflood: usuario {user_burst}/min, chat {chat_burst}/min',
  },
  profile_current_title: {
    italian: 'Profilo gruppo',
    english: 'Group plan',
    russian: 'План группы',
    spanish: 'Plan del grupo',
  },
  profile_set_title: {
    italian: 'Profilo gruppo impostato',
    english: 'Group plan set',
    russian: 'План группы установлен',
    spanish: 'Plan del grupo configurado',
  },
  media_tool_unavailable: {
    italian: 'Il tool media non è disponibile adesso.',
    english: 'The media tool is not available right now.',
    russian: 'Медиа-инструмент сейчас недоступен.',
    spanish: 'La herramienta de media no está disponible ahora.',
  },
  media_not_found: {
    italian: 'Non ho trovato un media scaricabile per "{query}".',
    english: 'I could not find downloadable media for "{query}".',
    russian: 'Не нашёл скачиваемое медиа для "{query}".',
    spanish: 'No encontré media descargable para "{query}".',
  },
  media_needs_query: {
    italian: 'Dimmi cosa devo scaricare o mandami un link diretto.',
    english: 'Tell me what to download or send a direct link.',
    russian: 'Скажи, что скачать, или пришли прямую ссылку.',
    spanish: 'Dime qué descargar o envíame un enlace directo.',
  },
  media_quota_exhausted: {
    italian: 'Il budget media del gruppo è esaurito per oggi.',
    english: 'The group media budget is exhausted for today.',
    russian: 'Медиа-бюджет группы на сегодня исчерпан.',
    spanish: 'El presupuesto de media del grupo se agotó por hoy.',
  },
  image_unavailable: {
    italian: 'Generatore immagini non disponibile adesso. Riprova tra poco.',
    english: 'Image generation is unavailable right now. Try again shortly.',
    russian: 'Генерация изображений сейчас недоступна. Попробуй позже.',
    spanish: 'La generación de imágenes no está disponible ahora. Inténtalo luego.',
  },
  image_needs_prompt: {
    italian: 'Dimmi cosa devo generare.',
    english: 'Tell me what to generate.',
    russian: 'Скажи, что нужно сгенерировать.',
    spanish: 'Dime qué debo generar.',
  },
  image_minor_refused: {
    italian: 'No: niente immagini sessualizzate o ambigue con minori.',
    english: 'No: no sexualized or ambiguous images involving minors.',
    russian: 'Нет: никаких сексуализированных или неоднозначных изображений с несовершеннолетними.',
    spanish: 'No: nada de imágenes sexualizadas o ambiguas con menores.',
  },
  image_quota_exhausted: {
    italian: 'Il budget immagini del gruppo è esaurito per oggi.',
    english: 'The group image budget is exhausted for today.',
    russian: 'Бюджет изображений группы на сегодня исчерпан.',
    spanish: 'El presupuesto de imágenes del grupo se agotó por hoy.',
  },
  image_done: {
    italian: 'Fatto: {prompt}',
    english: 'Done: {prompt}',
    russian: 'Готово: {prompt}',
    spanish: 'Hecho: {prompt}',
  },
  genvid_description: {
    italian: 'Genera un video corto da un prompt (es. /genvid un cane che si morde la coda)',
    english: 'Generate a short video from a prompt (e.g. /genvid a dog biting its tail)',
    russian: 'Сгенерировать короткое видео по описанию (напр. /genvid собака кусает свой хвост)',
    spanish: 'Genera un vídeo corto desde un prompt (p. ej. /genvid un perro mordiéndose la cola)',
  },
  video_needs_prompt: {
    italian: 'E che ti genero, il vuoto cosmico? Dimmi cosa: /genvid &lt;cosa deve succedere&gt;.',
    english: 'And what do I generate, the void? Tell me what: /genvid &lt;what happens&gt;.',
    russian: 'И что мне сгенерировать, пустоту? Скажи что: /genvid &lt;что происходит&gt;.',
    spanish: '¿Y qué te genero, la nada? Dime qué: /genvid &lt;qué pasa&gt;.',
  },
  video_done: {
    italian: 'Ecco il video: {prompt}',
    english: 'Here is the video: {prompt}',
    russian: 'Вот видео: {prompt}',
    spanish: 'Aquí está el vídeo: {prompt}',
  },
  video_unavailable: {
    italian: 'La generazione video non è configurata su questo backend.',
    english: 'Video generation is not configured on this backend.',
    russian: 'Генерация видео не настроена на этом бэкенде.',
    spanish: 'La generación de vídeo no está configurada en este backend.',
  },
  video_failed: {
    italian: 'La generazione video è andata a puttane. Riprova.',
    english: 'Video generation went to shit. Try again.',
    russian: 'Генерация видео накрылась. Попробуй снова.',
    spanish: 'La generación de vídeo se fue a la mierda. Inténtalo de nuevo.',
  },
  video_rate_limited: {
    italian: 'Un video alla volta, ansioso. Riprova tra {seconds}s.',
    english: 'One video at a time, eager beaver. Try again in {seconds}s.',
    russian: 'По одному видео за раз. Попробуй через {seconds}с.',
    spanish: 'Un vídeo a la vez, ansioso. Inténtalo en {seconds}s.',
  },
  media_rehost_failed: {
    italian: 'Non sono riuscito a rehostarlo, ma ecco il link: {url}',
    english: 'I could not rehost it, but here is the link: {url}',
    russian: 'Не смог перезалить, но вот ссылка: {url}',
    spanish: 'No pude resubirlo, pero aquí tienes el enlace: {url}',
  },
  media_rehost_duration_exceeded: {
    italian: 'Rehost disabilitato: video da {duration}, limite {limit}.',
    english: 'Rehost disabled: video is {duration}, limit is {limit}.',
    russian: 'Перезагрузка отключена: видео {duration}, лимит {limit}.',
    spanish: 'Rehost desactivado: vídeo de {duration}, límite {limit}.',
  },
  media_rehost_auto_failed: {
    italian:
      'Non riesco a scaricare questo contenuto: può richiedere accesso/cookie, aver raggiunto il limite media oppure essere temporaneamente bloccato. Riprova tra poco.',
    english:
      'I could not download this content: it may require access/cookies, have reached the media limit, or be temporarily blocked. Try again shortly.',
    russian:
      'Не удалось скачать этот материал: могут требоваться доступ/cookie, мог быть исчерпан лимит медиа или действует временная блокировка. Попробуйте позже.',
    spanish:
      'No pude descargar este contenido: puede requerir acceso/cookies, haber alcanzado el límite de medios o estar bloqueado temporalmente. Inténtalo pronto.',
  },
  botinfo_text: {
    italian:
      'Gooneuro (@GooNeuroBot) — creato e mantenuto da funboy. È scritto in TypeScript strict per Node.js ESM. GemRouter è il gateway dei modelli gestito da funboy. Endpoint, credenziali e dettagli di rete non vengono esposti.',
    english:
      'Gooneuro (@GooNeuroBot) — created and maintained by funboy. It is written in strict TypeScript for Node.js ESM. GemRouter is the model gateway managed by funboy. Endpoints, credentials, and network details are not exposed.',
    russian:
      'Gooneuro (@GooNeuroBot) создан и поддерживается funboy. Он написан на строгом TypeScript для Node.js ESM. GemRouter — шлюз моделей под управлением funboy. Адреса, учётные данные и сетевые сведения не раскрываются.',
    spanish:
      'Gooneuro (@GooNeuroBot) fue creado y es mantenido por funboy. Está escrito en TypeScript estricto para Node.js ESM. GemRouter es la puerta de enlace de modelos gestionada por funboy. No se exponen endpoints, credenciales ni datos de red.',
  },
  generated_image_autopost: {
    italian: 'Originale appena sfornata. Non fate i critici d’arte per finta.',
    english: 'Fresh original. Do not pretend you suddenly became art critics.',
    russian: 'Свежий оригинал. Не притворяйтесь внезапно искусствоведами.',
    spanish: 'Original recién hecho. No finjan que ahora son críticos de arte.',
  },
  choose_language: {
    italian: 'Scegli una lingua:',
    english: 'Pick a language:',
    russian: 'Выбери язык:',
    spanish: 'Elige un idioma:',
  },
  language_set: {
    italian: 'Lingua impostata su {language}.',
    english: 'Language set to {language}.',
    russian: 'Язык установлен: {language}.',
    spanish: 'Idioma configurado: {language}.',
  },
  not_authenticated: {
    italian: 'Questo qui non puoi farlo.',
    english: "You can't do that here.",
    russian: 'Тебе сюда нельзя.',
    spanish: 'No puedes hacer eso aquí.',
  },
  conversation_tracker_turned_on: {
    italian: 'Tracking conversazione ATTIVO. Ora ascolto.',
    english: "Conversation tracking ON. I'm listening now.",
    russian: 'Отслеживание разговора ВКЛ. Слушаю.',
    spanish: 'Seguimiento de conversación ACTIVADO. Estoy escuchando.',
  },
  conversation_tracker_turned_off: {
    italian: 'Tracking conversazione OFF. Rispondo solo se mi chiami.',
    english: 'Conversation tracking OFF. I only reply when poked.',
    russian: 'Отслеживание разговора ВЫКЛ. Отвечаю только когда зовут.',
    spanish: 'Seguimiento de conversación DESACTIVADO. Solo respondo si me llaman.',
  },
  autoengage_turned_on: {
    italian: 'Auto-intervento ATTIVO. Mi intrometto quando ne vale la pena.',
    english: "Auto-engage ON. I'll jump in when it's worth it.",
    russian: 'Авто-участие ВКЛ. Влезу, когда будет повод.',
    spanish: 'Auto-participación ACTIVADA. Me meteré cuando valga la pena.',
  },
  autoengage_turned_off: {
    italian: 'Auto-intervento OFF. Aspetto che mi chiamiate.',
    english: "Auto-engage OFF. I'll wait to be called.",
    russian: 'Авто-участие ВЫКЛ. Жду, когда позовут.',
    spanish: 'Auto-participación DESACTIVADA. Esperaré a que me llamen.',
  },
  autoengage_disabled: {
    italian: 'Risposte passive disattivate: rispondo solo a comandi, mention o reply dirette.',
    english:
      'Passive replies are disabled: I only respond to commands, direct mentions, or replies.',
    russian:
      'Пассивные ответы отключены: отвечаю только на команды, прямые упоминания или ответы мне.',
    spanish:
      'Las respuestas pasivas están desactivadas: solo respondo a comandos, menciones directas o respuestas.',
  },
  nsfw_unavailable: {
    italian: 'Il routing NSFW non è configurato su questo backend (nessun modello NSFW).',
    english: 'NSFW routing is not configured on this backend (no NSFW model set).',
    russian: 'NSFW-маршрутизация не настроена (модель NSFW не задана).',
    spanish: 'El enrutado NSFW no está configurado (sin modelo NSFW).',
  },
  nsfw_status: {
    italian: 'Routing NSFW di questa chat: {mode}. Usa /nsfw off|base|smart.',
    english: 'NSFW routing for this chat: {mode}. Use /nsfw off|base|smart.',
    russian: 'NSFW-режим этого чата: {mode}. Используй /nsfw off|base|smart.',
    spanish: 'Enrutado NSFW de este chat: {mode}. Usa /nsfw off|base|smart.',
  },
  nsfw_invalid: {
    italian: 'Uso: /nsfw off | base | smart (oppure on = base).',
    english: 'Usage: /nsfw off | base | smart (or on = base).',
    russian: 'Использование: /nsfw off | base | smart (или on = base).',
    spanish: 'Uso: /nsfw off | base | smart (o on = base).',
  },
  nsfw_set_off: {
    italian: 'Routing NSFW OFF. Qui uso sempre il modello di default.',
    english: 'NSFW routing OFF. Always using the default model here.',
    russian: 'NSFW ВЫКЛ. Здесь всегда обычная модель.',
    spanish: 'NSFW DESACTIVADO. Aquí siempre el modelo por defecto.',
  },
  nsfw_set_base: {
    italian: 'Routing NSFW ATTIVO (base). Tutta la chat usa il modello senza censura. 🔞',
    english: 'NSFW routing ON (base). This whole chat uses the uncensored model. 🔞',
    russian: 'NSFW ВКЛ (base). Весь чат использует нецензурную модель. 🔞',
    spanish: 'NSFW ACTIVADO (base). Todo el chat usa el modelo sin censura. 🔞',
  },
  nsfw_set_smart: {
    italian: 'Routing NSFW ATTIVO (smart). Passo al modello senza censura quando serve. 🔞',
    english:
      'NSFW routing ON (smart). I switch to the uncensored model when the vibe calls for it. 🔞',
    russian: 'NSFW ВКЛ (smart). Переключаюсь на нецензурную модель, когда нужно. 🔞',
    spanish: 'NSFW ACTIVADO (smart). Cambio al modelo sin censura cuando hace falta. 🔞',
  },
  user_banned: {
    italian: '{user_handle} bannato{ban_suffix}.',
    english: '{user_handle} banned{ban_suffix}.',
    russian: '{user_handle} забанен{ban_suffix}.',
    spanish: '{user_handle} baneado{ban_suffix}.',
  },
  user_unbanned: {
    italian: '{user_handle} sbannato. Comportati, stavolta.',
    english: '{user_handle} unbanned. Behave this time.',
    russian: '{user_handle} разбанен. Веди себя прилично.',
    spanish: '{user_handle} desbaneado. Pórtate bien esta vez.',
  },
  invalid_ban_args: {
    italian: 'Uso: /ban @handle [secondi] (o rispondi a un messaggio con /ban [secondi])',
    english: 'Usage: /ban @handle [seconds] (or reply to a message with /ban [seconds])',
    russian: 'Использование: /ban @handle [секунды] (или ответом на сообщение)',
    spanish: 'Uso: /ban @handle [segundos] (o responde a un mensaje con /ban [segundos])',
  },
  invalid_unban_args: {
    italian: 'Uso: /unban @handle',
    english: 'Usage: /unban @handle',
    russian: 'Использование: /unban @handle',
    spanish: 'Uso: /unban @handle',
  },
  message_response: {
    italian: '{response_text}',
    english: '{response_text}',
    russian: '{response_text}',
    spanish: '{response_text}',
  },
  streaming_message_response: {
    italian: '{response_text}',
    english: '{response_text}',
    russian: '{response_text}',
    spanish: '{response_text}',
  },
  message_moderation_failed: {
    italian: 'No, questo non lo dico. ({moderation_reason})',
    english: "Yeah, I'm not saying that. ({moderation_reason})",
    russian: 'Не, такое я не скажу. ({moderation_reason})',
    spanish: 'No, eso no lo digo. ({moderation_reason})',
  },
  capability_unavailable: {
    italian: 'Ora non posso - {capability} non è configurato su questo backend.',
    english: "I can't do that right now - {capability} isn't set up on this backend.",
    russian: 'Сейчас не могу - {capability} не настроен на этом бэкенде.',
    spanish: 'No puedo hacer eso ahora - {capability} no está configurado en este backend.',
  },
  generation_unavailable: {
    italian: 'Il modello non ha risposto in tempo. Riprova tra poco.',
    english: 'The model did not answer in time. Try again shortly.',
    russian: 'Модель не ответила вовремя. Попробуй ещё раз чуть позже.',
    spanish: 'El modelo no respondió a tiempo. Inténtalo de nuevo en un momento.',
  },
  generation_failed: {
    italian: 'Errore interno su questo turno. Riprova.',
    english: 'Internal error on this turn. Try again.',
    russian: 'Внутренняя ошибка на этом ходе. Попробуй ещё раз.',
    spanish: 'Error interno en este turno. Inténtalo de nuevo.',
  },
  terms_accept_button: {
    italian: '✅ Accetto',
    english: '✅ Accept',
    russian: '✅ Принять',
    spanish: '✅ Aceptar',
  },
  terms_decline_button: {
    italian: '❌ Rifiuto',
    english: '❌ Decline',
    russian: '❌ Отклонить',
    spanish: '❌ Rechazar',
  },
  terms_accepted: {
    italian: 'Grazie {user_handle}, termini accettati: sei dentro. 🤝',
    english: 'Thanks {user_handle}, terms accepted: you are in. 🤝',
    russian: 'Спасибо, {user_handle}, условия приняты: ты в деле. 🤝',
    spanish: 'Gracias {user_handle}, términos aceptados: estás dentro. 🤝',
  },
  terms_declined: {
    italian:
      '{user_handle} ha rifiutato i termini. I dati salvati sono stati cancellati. Accetta i termini per usare GoonersBot.',
    english:
      '{user_handle} declined the terms. Stored data was cleared. Accept the terms to use GoonersBot.',
    russian:
      '{user_handle} отклонил условия. Данные удалены. Прими условия, чтобы пользоваться GoonersBot.',
    spanish:
      '{user_handle} rechazó los términos. Los datos fueron borrados. Acepta los términos para usar GoonersBot.',
  },
  terms_already_accepted: {
    italian: 'Hai già accettato i termini. Tutto ok. 🤝',
    english: 'You already accepted the terms. All good. 🤝',
    russian: 'Ты уже принял условия. Всё ок. 🤝',
    spanish: 'Ya aceptaste los términos. Todo bien. 🤝',
  },
  invalid_terms_action: {
    italian: "Quell'azione sui termini non ha funzionato. Riprova con /terms.",
    english: 'That terms action did not compute. Try /terms again.',
    russian: 'Это действие не сработало. Попробуй /terms снова.',
    spanish: 'Esa acción no funcionó. Intenta /terms de nuevo.',
  },
  terms_text: {
    italian: [
      "<strong>📋 Termini d'uso di GoonersBot</strong>",
      '',
      'Usando GoonersBot in questa chat accetti che:',
      '',
      '<strong>🔒 Dati e memoria</strong>',
      '• I <b>messaggi</b> possono essere elaborati e salvati per risposte contestuali e memoria di gruppo.',
      "• Le <b>immagini</b> che invii (quando ti rivolgi a GoonersBot) possono essere descritte dall'AI.",
      "• L'<b>audio</b> che invii (quando ti rivolgi a GoonersBot) può essere trascritto in testo.",
      '• I <b>fatti</b> su utenti/gruppo vengono salvati per tenere viva la lore.',
      "• L'<b>utilizzo</b> personale e le quote condivise del gruppo (richieste, web, news, immagini e media) vengono tracciati per applicare i limiti del piano.",
      '',
      '<strong>⚡ I tuoi controlli</strong>',
      '• /reset cancella la memoria della conversazione.',
      '• /clearfacts cancella i fatti salvati.',
      '• /stop mette GoonersBot a nanna in questa chat.',
      '• Se rifiuti, i tuoi dati personalizzati vengono cancellati (termini e stato di ban restano per sicurezza).',
      '',
      `<strong>🔗 Open source:</strong> <a href="${GITHUB_URL}">GoonersBot su GitHub</a>`,
    ].join('\n'),
    english: [
      '<strong>📋 GoonersBot Terms of Use</strong>',
      '',
      'By using GoonersBot in this chat you agree that:',
      '',
      '<strong>🔒 Data &amp; Memory</strong>',
      '• <b>Messages</b> may be processed and stored to give context-aware replies and keep group memory.',
      '• <b>Images</b> you send (when GoonersBot is addressed) may be described by AI.',
      '• <b>Voice</b> you send (when GoonersBot is addressed) may be transcribed to text.',
      '• <b>Facts</b> about users/group are stored to keep the lore alive.',
      '• Personal <b>usage</b> and shared group quotas (requests, web, news, images and media) are tracked to enforce the selected plan.',
      '',
      '<strong>⚡ Your controls</strong>',
      '• /reset wipes the conversation memory.',
      '• /clearfacts wipes stored facts.',
      '• /stop puts GoonersBot to sleep in this chat.',
      '• Decline and your custom stored data is cleared (terms + ban status are kept for safety).',
      '',
      `<strong>🔗 Open source:</strong> <a href="${GITHUB_URL}">GoonersBot on GitHub</a>`,
    ].join('\n'),
    russian: [
      '<strong>📋 Условия использования GoonersBot</strong>',
      '',
      'Используя GoonersBot в этом чате, ты соглашаешься, что:',
      '',
      '<strong>🔒 Данные и память</strong>',
      '• <b>Сообщения</b> могут обрабатываться и храниться для контекстных ответов и групповой памяти.',
      '• <b>Изображения</b> (когда обращаются к GoonersBot) могут описываться ИИ.',
      '• <b>Голос</b> (когда обращаются к GoonersBot) может транскрибироваться.',
      '• <b>Факты</b> о пользователях/группе хранятся для истории.',
      '• Личное <b>использование</b> и общие квоты группы (запросы, web, новости, изображения и медиа) отслеживаются для лимитов плана.',
      '',
      '<strong>⚡ Твои возможности</strong>',
      '• /reset очищает память разговора.',
      '• /clearfacts очищает факты.',
      '• /stop усыпляет GoonersBot в этом чате.',
      '• Отказ - твои данные удаляются (условия и статус бана сохраняются).',
      '',
      `<strong>🔗 Открытый код:</strong> <a href="${GITHUB_URL}">GoonersBot на GitHub</a>`,
    ].join('\n'),
    spanish: [
      '<strong>📋 Términos de uso de GoonersBot</strong>',
      '',
      'Al usar GoonersBot en este chat aceptas que:',
      '',
      '<strong>🔒 Datos y memoria</strong>',
      '• Los <b>mensajes</b> pueden procesarse y almacenarse para respuestas con contexto y memoria de grupo.',
      '• Las <b>imágenes</b> que envíes (cuando te diriges a GoonersBot) pueden ser descritas por IA.',
      '• El <b>audio</b> que envíes (cuando te diriges a GoonersBot) puede transcribirse a texto.',
      '• Los <b>datos</b> de usuarios/grupo se guardan para mantener la lore.',
      '• El <b>uso</b> personal y las cuotas compartidas del grupo (solicitudes, web, noticias, imágenes y media) se rastrean para aplicar el plan.',
      '',
      '<strong>⚡ Tus controles</strong>',
      '• /reset borra la memoria de conversación.',
      '• /clearfacts borra los datos guardados.',
      '• /stop duerme a GoonersBot en este chat.',
      '• Si rechazas, tus datos personalizados se borran (términos y estado de baneo se conservan).',
      '',
      `<strong>🔗 Código abierto:</strong> <a href="${GITHUB_URL}">GoonersBot en GitHub</a>`,
    ].join('\n'),
  },
  vision_usage: {
    italian: 'Mandami o rispondi a una foto/video con <em>/visione</em>.',
    english: 'Send or reply to a photo/video with <em>/vision</em>.',
    russian: 'Отправьте или ответьте на фото/видео командой <em>/vision</em>.',
    spanish: 'Envía o responde a una foto/video con <em>/vision</em>.',
  },
  vision_unavailable: {
    italian: 'La visione non riesce a leggere questo media adesso.',
    english: 'Vision cannot read this media right now.',
    russian: 'Сейчас vision не может прочитать этот медиафайл.',
    spanish: 'Vision no puede leer este contenido ahora mismo.',
  },
  vision_result: {
    italian: '<strong>Visione:</strong> {description}',
    english: '<strong>Vision:</strong> {description}',
    russian: '<strong>Vision:</strong> {description}',
    spanish: '<strong>Vision:</strong> {description}',
  },
  help_intro_text: {
    italian:
      "<strong>GoonersBot 🤖</strong>\nL'amico bastardo del gruppo: capisco testo, voce, immagini, video e documenti; cerco fonti, creo media, ricordo persone e contesto e provo prima a essere utile. Questo elenco è generato dai comandi davvero attivi.",
    english:
      '<strong>GoonersBot 🤖</strong>\nYour group’s useful bastard friend: I understand text, voice, images, video and documents; research sources, create media, and remember people and context. This list is generated from the commands that are actually live.',
    russian:
      '<strong>GoonersBot 🤖</strong>\nПолезный мерзавец вашей группы: понимаю текст, голос, изображения, видео и документы, ищу источники, создаю медиа и помню людей и контекст. Список собран из реально активных команд.',
    spanish:
      '<strong>GoonersBot 🤖</strong>\nEl amigo cabrón pero útil del grupo: entiendo texto, voz, imágenes, vídeo y documentos; busco fuentes, creo medios y recuerdo personas y contexto. La lista sale de los comandos realmente activos.',
  },
  capabilities_empty: {
    italian:
      'Nessuna capacità dinamica installata. Un bot admin può usare /learn &lt;richiesta&gt;.',
    english: 'No dynamic capability is installed. A bot admin can use /learn &lt;request&gt;.',
    russian:
      'Динамических возможностей пока нет. Админ бота может использовать /learn &lt;запрос&gt;.',
    spanish:
      'No hay capacidades dinámicas instaladas. Un admin del bot puede usar /learn &lt;petición&gt;.',
  },
  capabilities_list: {
    italian: '<strong>Capacità eseguibili e stato runtime</strong>\n{capabilities}',
    english: '<strong>Executable capabilities and runtime state</strong>\n{capabilities}',
    russian: '<strong>Исполняемые возможности и состояние среды</strong>\n{capabilities}',
    spanish: '<strong>Capacidades ejecutables y estado del entorno</strong>\n{capabilities}',
  },
  learn_usage: {
    italian:
      'Uso: /learn &lt;cosa imparare&gt; · /learn code &lt;modifica&gt; · /learn status [job]',
    english:
      'Usage: /learn &lt;what to learn&gt; · /learn code &lt;change&gt; · /learn status [job]',
    russian: 'Использование: /learn &lt;чему научиться&gt;',
    spanish: 'Uso: /learn &lt;qué quieres que aprenda&gt;',
  },
  community_summary: {
    italian:
      '<strong>Awareness della community</strong>\nMembri conosciuti: {members} · attivi negli ultimi 30 giorni: {active_members}\nInteressi/ruoli/stili vivi: {facets} · running joke attivi: {jokes} · norme di chat: {norms}\nTemi del momento: {themes}\n\nMostro solo copertura aggregata e temi pubblici: rapporti e punteggi personali restano contesto privato.',
    english:
      '<strong>Community awareness</strong>\nKnown members: {members} · active in the last 30 days: {active_members}\nLive interests/roles/styles: {facets} · active running jokes: {jokes} · chat norms: {norms}\nCurrent themes: {themes}\n\nOnly aggregate coverage and public themes are shown; personal relationship signals stay private.',
    russian:
      '<strong>Знание сообщества</strong>\nИзвестно участников: {members} · активны за 30 дней: {active_members}\nАктуальные интересы/роли/стили: {facets} · шутки: {jokes} · нормы чата: {norms}\nТемы: {themes}',
    spanish:
      '<strong>Conocimiento de la comunidad</strong>\nMiembros conocidos: {members} · activos en 30 días: {active_members}\nIntereses/roles/estilos vivos: {facets} · bromas activas: {jokes} · normas: {norms}\nTemas: {themes}',
  },
  socialstatus_summary: {
    italian:
      '<strong>Stato memoria sociale</strong>\nProfili: {members}\nFacet attive: {active_facets} · revisionate/ritirate/stale: {lifecycle_facets}\nRelazioni direzionali: {relationships} · running joke: {jokes} · norme: {norms}\nVersione stato chat: {version}',
    english:
      '<strong>Social-memory health</strong>\nProfiles: {members}\nActive facets: {active_facets} · revised/retracted/stale: {lifecycle_facets}\nDirectional relationships: {relationships} · running jokes: {jokes} · norms: {norms}\nChat-state version: {version}',
    russian:
      '<strong>Состояние социальной памяти</strong>\nПрофили: {members}\nАктивные признаки: {active_facets} · изменённые/устаревшие: {lifecycle_facets}\nСвязи: {relationships} · шутки: {jokes} · нормы: {norms}\nВерсия: {version}',
    spanish:
      '<strong>Estado de memoria social</strong>\nPerfiles: {members}\nFacetas activas: {active_facets} · revisadas/retiradas: {lifecycle_facets}\nRelaciones: {relationships} · bromas: {jokes} · normas: {norms}\nVersión: {version}',
  },
  del_description: {
    italian: 'Cancella un messaggio del bot (rispondi al messaggio con /del)',
    english: 'Delete a bot message (reply to the message with /del)',
    russian: 'Удалить сообщение бота (ответьте на сообщение с /del)',
    spanish: 'Eliminar un mensaje del bot (responde al mensaje con /del)',
  },
  del_needs_reply: {
    italian: 'Rispondi a un messaggio del bot con /del per cancellarlo.',
    english: 'Reply to a bot message with /del to delete it.',
    russian: 'Ответьте на сообщение бота с /del, чтобы удалить его.',
    spanish: 'Responde a un mensaje del bot con /del para eliminarlo.',
  },
  del_not_bot_message: {
    italian: 'Puoi usare /del solo rispondendo a un messaggio inviato da me.',
    english: 'You can only use /del in reply to a message sent by me.',
    russian: 'Вы можете использовать /del только в ответ на сообщение бота.',
    spanish: 'Solo puedes usar /del respondiendo a un mensaje enviado por mí.',
  },
};

/**
 * Localizer: looks up a translation key for a given language, falling back to the default
 * language, then to the key itself. Supports `{var}` interpolation.
 */
export class Localizer {
  constructor(
    private readonly defaultLanguage: string,
    private readonly map: TranslationMap = translations,
  ) {}

  /** All languages that appear in at least one translation key. Drives the /language keyboard. */
  supportedLanguages(): string[] {
    const langs = new Set<string>();
    for (const key of Object.keys(this.map)) {
      const entry = this.map[key];
      if (!entry) continue;
      for (const lang of Object.keys(entry)) langs.add(lang);
    }
    return [...langs].sort();
  }

  has(key: string): boolean {
    return key in this.map;
  }

  /**
   * Resolve a key in the given language with `{var}` interpolation.
   * Returns null if the key is unknown (so callers can decide on a fallback).
   */
  t(key: string, vars: Record<string, ResponseVariable> = {}, language?: string): string | null {
    const entry = this.map[key];
    if (!entry) return null;
    const lang = language ?? this.defaultLanguage;
    const template = entry[lang] ?? entry[this.defaultLanguage] ?? Object.values(entry)[0];
    if (template === undefined) return null;
    return interpolate(template, vars);
  }

  /**
   * Resolve a localized string as visible plain text. The conversational pipeline subsequently
   * applies its own CommonMark renderer, so carrying HTML entities into it would double-escape
   * prompts such as `<brano>`.
   */
  tPlain(
    key: string,
    vars: Record<string, ResponseVariable> = {},
    language?: string,
  ): string | null {
    const html = this.t(key, vars, language);
    return html === null ? null : localizedHtmlToPlain(html);
  }
}

/** Mark a pre-sanitized internal fragment as intentional Telegram HTML for interpolation. */
export function trustedHtml(value: string): TrustedHtmlValue {
  return { kind: 'trusted_html', value };
}

function interpolate(template: string, vars: Record<string, ResponseVariable>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const v = vars[name];
    if (v === undefined) return match;
    if (typeof v === 'object' && v.kind === 'trusted_html') return v.value;
    return escapeHtml(String(v));
  });
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function localizedHtmlToPlain(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&#(\d+);/g, (_match, number: string) =>
      String.fromCodePoint(Number.parseInt(number, 10)),
    )
    .replace(/&#x([0-9a-f]+);/gi, (_match, number: string) =>
      String.fromCodePoint(Number.parseInt(number, 16)),
    )
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}
