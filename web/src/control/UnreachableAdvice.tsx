/** Also fits a hub that answers, but refuses control from this address. */
export function UnreachableAdvice() {
  return (
    <>
      The hub cannot be reached, or it refuses control from this address, for example through a
      proxy. Open the page through <code>http://127.0.0.1</code> on the machine that runs the hub.
    </>
  );
}
