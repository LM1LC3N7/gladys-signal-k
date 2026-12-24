// -----------------------------------------------------------------------------
// The texts shown to the user (status, buttons, refused commands). Never a
// value of the boat, a token, nor a text of the server other than its version.
// -----------------------------------------------------------------------------

/** 45 s, 5 min. */
const delay = (ms) => {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
};

const REASONS = {
  network: {
    en: 'the server cannot be reached',
    fr: 'le serveur est injoignable',
  },
  timeout: {
    en: 'the server did not answer in time',
    fr: 'le serveur n’a pas répondu à temps',
  },
  size: {
    en: 'its answer is too large',
    fr: 'sa réponse est trop grosse',
  },
  redirect: {
    en: 'the server redirects to another address, never followed: type the final address, https:// included if needed',
    fr: 'le serveur redirige vers une autre adresse, jamais suivie : saisissez l’adresse finale, avec https:// s’il le faut',
  },
  rate_limited: {
    en: 'the server asks to slow down',
    fr: 'le serveur demande de ralentir',
  },
  unavailable: {
    en: 'the server reports an error',
    fr: 'le serveur signale une erreur',
  },
  http: {
    en: 'unexpected answer of the server',
    fr: 'réponse inattendue du serveur',
  },
  proxy: {
    en: 'something in front of the Signal K server (a proxy?) asks for its own access, which this integration cannot give; the token was not sent',
    fr: 'quelque chose devant le serveur Signal K (un proxy ?) demande son propre accès, que cette intégration ne sait pas donner ; le jeton n’a pas été envoyé',
  },
  not_signalk: {
    en: 'the program at this address is not a Signal K server',
    fr: 'le programme à cette adresse n’est pas un serveur Signal K',
  },
  bad_response: {
    en: 'the answer of the server is unreadable',
    fr: 'la réponse du serveur est illisible',
  },
  no_identity: {
    en: 'the server gives no identifier for the boat (uuid or mmsi)',
    fr: 'le serveur ne donne aucun identifiant du bateau (uuid ou mmsi)',
  },
};

export const T = {
  config: {
    address_missing: {
      en: 'Type the address of the Signal K server in the configuration.',
      fr: 'Saisissez l’adresse du serveur Signal K dans la configuration.',
    },
    address_invalid: {
      en: 'The address is not valid: a name or an IP address, with :port if not 3000, or a full http(s):// address.',
      fr: 'L’adresse n’est pas valide : un nom ou une adresse IP, avec :port si ce n’est pas 3000, ou une adresse http(s):// complète.',
    },
    token_invalid: {
      en: 'The access token is not valid: paste it whole, without spaces.',
      fr: 'Le jeton d’accès n’est pas valide : collez-le en entier, sans espaces.',
    },
    certificate_invalid: {
      en: 'The certificate fingerprint is not valid: 64 hexadecimal digits (SHA-256), with or without colons.',
      fr: 'L’empreinte du certificat n’est pas valide : 64 chiffres hexadécimaux (SHA-256), avec ou sans deux-points.',
    },
  },
  configUnreadable: (ms) => ({
    en: `The configuration could not be read from Gladys; next try in ${delay(ms)}.`,
    fr: `La configuration n’a pas pu être lue dans Gladys ; nouvel essai dans ${delay(ms)}.`,
  }),
  memoryWaiting: {
    en: 'Waiting for the storage of the integration (/data), which says whether this token was already refused. The test button goes on without it.',
    fr: 'En attente du stockage de l’intégration (/data), qui dit si ce jeton a déjà été refusé. Le bouton de test s’en passe.',
  },
  connecting: {
    en: 'Reading the Signal K server…',
    fr: 'Lecture du serveur Signal K…',
  },
  needsAccess: {
    en: 'The server asks for an access: use the “Request access” button, then approve it on the server, or paste a token.',
    fr: 'Le serveur demande un accès : utilisez le bouton « Demander l’accès », puis approuvez-le sur le serveur, ou collez un jeton.',
  },
  refused: {
    en: 'The server refused the access token. It is not sent again: request a new access, paste another token, or use the test button to try it once more.',
    fr: 'Le serveur a refusé le jeton d’accès. Il n’est plus renvoyé : demandez un nouvel accès, collez un autre jeton, ou utilisez le bouton de test pour l’essayer encore une fois.',
  },
  certificate: (seen) => ({
    en: `The certificate of the server is not trusted; nothing was sent. Fingerprint seen: ${seen ?? 'none'}. If it is the one of your server, type it in the configuration.`,
    fr: `Le certificat du serveur n’est pas reconnu ; rien n’a été envoyé. Empreinte vue : ${seen ?? 'aucune'}. Si c’est celle de votre serveur, saisissez-la dans la configuration.`,
  }),
  failed: (kind, ms) => {
    const reason = REASONS[kind] ?? REASONS.network;
    return {
      en: `Not connected: ${reason.en}. Next try in ${delay(ms)}.`,
      fr: `Non connecté : ${reason.fr}. Nouvel essai dans ${delay(ms)}.`,
    };
  },
  ok: (version, devices) => ({
    en: `Connected to the Signal K server${version ? ` ${version}` : ''}: ${devices} ${devices === 1 ? 'device' : 'devices'} in the Discovery tab.`,
    fr: `Connecté au serveur Signal K${version ? ` ${version}` : ''} : ${devices} ${devices === 1 ? 'appareil' : 'appareils'} dans l’onglet Découverte.`,
  }),
  nothingCurrent: (version) => ({
    en: `The Signal K server${version ? ` ${version}` : ''} answers, but gives no current value: is the boat electronics on?`,
    fr: `Le serveur Signal K${version ? ` ${version}` : ''} répond, mais ne donne aucune valeur actuelle : l’électronique du bateau est-elle allumée ?`,
  }),
  identityWaiting: {
    en: 'The server answers. Waiting for the storage of the integration (/data), which says which boat this is: without it, your devices could appear twice.',
    fr: 'Le serveur répond. En attente du stockage de l’intégration (/data), qui dit de quel bateau il s’agit : sans lui, vos appareils pourraient apparaître en double.',
  },
  boat: {
    question: {
      en: 'Connected, but the server identifies the boat differently (an MMSI added or removed?). If it is the same boat, click “Same boat as before” to keep your devices. If it is another one, add its devices from the Discovery tab.',
      fr: 'Connecté, mais le serveur identifie le bateau autrement (un MMSI ajouté ou retiré ?). Si c’est le même bateau, cliquez sur « Même bateau qu’avant » pour garder vos appareils. Si c’en est un autre, ajoutez ses appareils depuis l’onglet Découverte.',
    },
    kept: {
      en: 'Your devices are kept for this boat.',
      fr: 'Vos appareils sont gardés pour ce bateau.',
    },
    nothing: {
      en: 'Nothing to confirm: this button only serves when the status asks whether it is the same boat.',
      fr: 'Rien à confirmer : ce bouton ne sert que lorsque le statut demande s’il s’agit du même bateau.',
    },
  },
  access: {
    sent: {
      en: 'Request sent. On the server: Security → Access Requests, approve “Gladys Assistant”. Gladys gets the token by itself within the hour.',
      fr: 'Demande envoyée. Sur le serveur : Security → Access Requests, approuvez « Gladys Assistant ». Gladys reçoit le jeton toute seule dans l’heure.',
    },
    waiting: {
      en: 'A request already waits for your approval on the server: Security → Access Requests.',
      fr: 'Une demande attend déjà votre accord sur le serveur : Security → Access Requests.',
    },
    already: {
      en: 'The server already holds a request of this integration whose answer was lost: deny it in Security → Access Requests, then click again.',
      fr: 'Le serveur a déjà une demande de cette intégration dont la réponse est perdue : refusez-la dans Security → Access Requests, puis cliquez à nouveau.',
    },
    disabled: {
      en: 'The server does not take access requests: tick “Allow New Device Registration” in Security → Settings, or paste a token.',
      fr: 'Le serveur ne prend pas de demande d’accès : cochez « Allow New Device Registration » dans Security → Settings, ou collez un jeton.',
    },
    unsupported: {
      en: 'The server has no access requests (security turned off, or too old): no token is needed when it is off.',
      fr: 'Le serveur n’a pas de demande d’accès (sécurité désactivée, ou trop ancien) : aucun jeton n’est nécessaire quand elle est désactivée.',
    },
    busy: {
      en: 'The server has too many requests waiting: clear them in Security → Access Requests, then click again later.',
      fr: 'Le serveur a trop de demandes en attente : videz-les dans Security → Access Requests, puis cliquez à nouveau plus tard.',
    },
    uncertain: {
      en: 'The request may have been sent, without an answer. It is not sent again by itself: look at Security → Access Requests on the server, deny it if it is there, then click again.',
      fr: 'La demande est peut-être partie, sans réponse. Elle n’est pas renvoyée toute seule : regardez Security → Access Requests sur le serveur, refusez-la si elle y est, puis cliquez à nouveau.',
    },
    notSent: {
      en: 'The server cannot be reached: nothing was sent.',
      fr: 'Le serveur est injoignable : rien n’a été envoyé.',
    },
    denied: {
      en: 'The access request was denied on the server.',
      fr: 'La demande d’accès a été refusée sur le serveur.',
    },
    lost: {
      en: 'The access request is no longer known by the server, or was not answered within the hour: click “Request access” again.',
      fr: 'La demande d’accès n’est plus connue du serveur, ou est restée sans réponse pendant une heure : cliquez à nouveau sur « Demander l’accès ».',
    },
  },
  device: {
    unreachable: {
      en: 'The Signal K server gives no answer: the values shown are old.',
      fr: 'Le serveur Signal K ne donne pas de réponse : les valeurs affichées sont anciennes.',
    },
    noValue: {
      en: 'The Signal K server gives no current value for this device: the values shown are old.',
      fr: 'Le serveur Signal K ne donne aucune valeur actuelle pour cet appareil : les valeurs affichées sont anciennes.',
    },
  },
  command: {
    readOnly: { en: 'This value is read only: nothing was sent.' },
    disabled: { en: 'Switches are turned off in the configuration: nothing was sent.' },
    badValue: { en: 'Unknown value (on or off expected): nothing was sent.' },
    unknown: { en: 'The server does not give this switch now: nothing was sent.' },
    whichBoat: {
      en: 'The server identifies the boat differently: the integration does not know whether it is the same boat, and nothing was sent. If it is, click “Same boat as before” in the configuration, then send the command again.',
    },
    proof: {
      en: 'The integration could not check with the server that it is still the same boat: nothing was sent. Try again in a moment.',
    },
    storage: {
      en: 'The storage of the integration (/data) cannot be read, and only it tells whether this is the same boat: nothing was sent. Try again in a moment.',
    },
    notConnected: { en: 'Not connected to the Signal K server: nothing was sent.' },
    busy: { en: 'A command is already running on this switch: nothing was sent.' },
    replaced: {
      en: 'Replaced by a later “Off”: it was cut, without confirmation. Look at the switch itself.',
    },
    notSent: { en: 'The Signal K server cannot be reached: nothing was sent.' },
    noRight: {
      en: 'The server refused the command: the access must allow writing (request it again with the switches option on).',
    },
    refused: { en: 'The server refused the command.' },
    unconfirmed: {
      en: 'Command sent, without confirmation: it is not sent again. Look at the switch itself.',
    },
  },
};
