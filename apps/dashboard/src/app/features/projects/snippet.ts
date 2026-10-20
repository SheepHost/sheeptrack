/** Copy-paste integration snippet for a project. Assumes the server serves the web SDK at /sdk/sheeptrack.js. */
export function snippet(publicKey: string, origin: string): string {
  return `<script type="module">
  import { init } from '${origin}/sdk/sheeptrack.js';
  init('${publicKey}', { apiHost: '${origin}' });
</script>`;
}
