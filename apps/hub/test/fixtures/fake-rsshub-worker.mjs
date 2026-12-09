// Stands in for the RSSHub worker: same IPC protocol, no RSSHub, no network.
// A path containing "crash" exits mid-read, "hang" never answers, "malformed" answers something that
// is not a reply, "fail" answers an error; any other path gets one Facebook item whose id is this
// process id (so a test can tell a restarted worker apart), under the feed title "Fake group".
process.on('message', (msg) => {
  if (msg.path.includes('crash')) process.exit(3);
  if (msg.path.includes('hang')) return;
  if (msg.path.includes('malformed')) {
    process.send({ id: msg.id, ok: 'yes' });
    return;
  }
  if (msg.path.includes('fail')) {
    process.send({ id: msg.id, ok: false, code: 'NOT_FOUND', message: 'no such group' });
    return;
  }
  process.send({ id: msg.id, ok: true, title: 'Fake group', items: [{ guid: `facebook:${process.pid}`, link: `https://www.facebook.com/groups/g/posts/${process.pid}/`, title: process.env.HUB_KEK ?? 'no-secret' }] });
});
process.on('disconnect', () => process.exit(0));
