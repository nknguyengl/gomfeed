// Test-only commands for the command host: `demo echo <text>` reads the tab it was given.
export const commands = [
  {
    site: 'demo',
    name: 'echo',
    access: 'read',
    args: [{ name: 'text', type: 'string', required: true, positional: true }],
    func: async (page, kwargs) => {
      await page.goto('data:text/html,<title>demo</title>', { waitUntil: 'none' });
      return [{ text: kwargs.text, title: await page.evaluate('document.title') }];
    },
  },
];
