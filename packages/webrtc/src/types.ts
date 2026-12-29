export type LumeIceServer = RTCIceServer;

/** Why a session is over for this end. */
export type LumeDisconnectReason =
  /** This end closed it. */
  | 'user'
  /** The technician closed the session for everybody. */
  | 'ended'
  /** Its time ran out. */
  | 'expired'
  /** The technician went away and did not come back. */
  | 'host-left'
  /** The same person opened it in another window. */
  | 'replaced'
  /** Somebody else is already in it. */
  | 'busy'
  /** Another technician attends it now. */
  | 'handed-over'
  /** The credentials are not valid for this session. */
  | 'refused'
  /** Nothing got through for too long. */
  | 'connection-lost';

/** The path between the two people, as the interface needs to tell it. */
export type LumePeerState =
  | 'idle'
  /** Asking the service to come in, for the first time. */
  | 'signaling-connecting'
  /** In the session. The other person is not. */
  | 'awaiting-peer'
  | 'negotiating'
  | 'connected'
  /** It worked and has stopped working. Everything is being tried again. */
  | 'reconnecting'
  | 'closed';

/**
 * The other person, as the service sees them. `changing` is for the moment
 * between a technician who has handed the session over and the next one.
 */
export type LumePresence = 'absent' | 'changing' | 'here' | 'away';
