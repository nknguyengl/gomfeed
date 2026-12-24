import { afterEach, describe, expect, it, vi } from 'vitest';

import { APP_ONLY_SEGMENTS, DEMO_HOME } from '../routes';
import { guardLinks, linkVerdict } from './link-guard';

const SITE = 'https://gomfeed.com';

describe('linkVerdict', () => {
  it.each([`/demo`, `/demo/`, `/demo${DEMO_HOME}`, `/demo${DEMO_HOME}/`, `/demo${DEMO_HOME}/leads/?status=posted`, `/demo${DEMO_HOME}/sources?new=true`, '/', '/download/'])('lets %s go on', (href) => {
    expect(linkVerdict(href, SITE, 'vi')).toEqual({ go: true });
  });

  it('explains every page only the app has', () => {
    for (const segment of APP_ONLY_SEGMENTS) expect(linkVerdict(`/demo${DEMO_HOME}/${segment}/`, SITE, 'vi')).toEqual({ notice: 'appOnly' });
    expect(linkVerdict('/demo/new-workspace', SITE, 'vi')).toEqual({ notice: 'appOnly' });
    expect(linkVerdict('/demo/admin', SITE, 'vi')).toEqual({ notice: 'appOnly' });
  });

  it('never follows a made-up post', () => {
    expect(linkVerdict('https://facebook.example.com/groups/1', SITE, 'vi')).toEqual({ notice: 'sampleLink' });
    expect(linkVerdict('javascript:alert(1)', SITE, 'vi')).toEqual({ notice: 'sampleLink' });
  });

  it('opens the guides in the visitor’s language', () => {
    expect(linkVerdict('/docs/sources/#x', SITE, 'vi')).toEqual({ go: true });
    expect(linkVerdict('/docs/sources/#x', SITE, 'en')).toEqual({ open: '/en/docs/sources/#x' });
  });
});

describe('guardLinks', () => {
  let stop = () => {};
  afterEach(() => {
    stop();
    document.body.replaceChildren();
  });

  function click(href: string, init: MouseEventInit = {}, type = 'click') {
    const say = vi.fn();
    stop = guardLinks('vi', say);
    document.body.innerHTML = `<a href="${href}"><span>x</span></a>`;
    // jsdom does not navigate; this keeps it from saying so.
    document.body.onclick = (event) => event.defaultPrevented || event.preventDefault();
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    const seen = vi.fn();
    document.body.addEventListener(type, () => seen(), { once: true });
    const stopped = { value: false };
    window.addEventListener(type, (e) => (stopped.value = e.defaultPrevented), { capture: true, once: true });
    document.querySelector('span')!.dispatchEvent(event);
    return { say, stopped: stopped.value, seen };
  }

  it('stops an app link, says so, and still lets the menu around it hear the click', () => {
    const { say, stopped, seen } = click(`/demo${DEMO_HOME}/agents`);
    expect(stopped).toBe(true);
    expect(say).toHaveBeenCalledWith('appOnly');
    expect(seen).toHaveBeenCalledOnce();
  });

  it('leaves the demo’s own links alone', () => {
    expect(click(`/demo${DEMO_HOME}/leads`)).toMatchObject({ stopped: false });
  });

  it('stops a made-up post’s link however it is opened', () => {
    expect(click('https://x.example.com/1', { button: 1 }, 'auxclick').say).toHaveBeenCalledWith('sampleLink');
    expect(click('https://x.example.com/1', { metaKey: true }).say).toHaveBeenCalledWith('sampleLink');
  });

  it('lets an app link open in a new tab, where its own page answers', () => {
    const { say, stopped } = click(`/demo${DEMO_HOME}/agents`, { metaKey: true });
    expect(stopped).toBe(false);
    expect(say).not.toHaveBeenCalled();
  });
});
