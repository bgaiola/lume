/**
 * The part of an address that may be written to a log.
 *
 * An invitation token or a session code opens something by itself, and what
 * people search for has customers' names in it. Session ids are safe, and what
 * support needs to follow one case.
 */
export function loggableUrl(url: string): string {
  const [path = ''] = url.split('?', 1);
  return path
    .replace(/(\/invitations\/)[^/]+/i, '$1:token')
    .replace(/(\/sessions\/)(?!stats$)[^/]{5}(?=\/|$)/i, '$1:code');
}
