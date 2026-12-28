// The top of every signed-in page: a title over the landing page's sky, and the same cat with something to say.
import { followPointer, partOfDay } from './landing.js';

export function createHero($) {
  const hero = $('app-header');
  const cat = $('hero-cat');
  let line = '';
  let timer;
  const show = (mood, text) => {
    hero.dataset.mood = mood;
    $('hero-says').textContent = text;
  };
  const say = (text) => {
    line = text;
    if (hero.dataset.mood !== 'cheer') show('idle', line);
  };
  const cheer = (text) => {
    show('cheer', text);
    clearTimeout(timer);
    timer = setTimeout(() => show('idle', line), 3500);
  };
  followPointer(document, cat);
  cat.onclick = () => cheer('Meow!');

  return {
    say,
    cheer,
    /** Without a title, greets the person by the time of day. */
    title(title, about, name) {
      const [time, greeting] = partOfDay(new Date().getHours());
      document.documentElement.dataset.time = time;
      $('hero-title').textContent = title || (name ? greeting.replace('!', `, ${name}!`) : greeting);
      $('hero-about').textContent = about;
      $('hero-about').hidden = !about;
      document.title = `MACHAi HR – ${title || 'Daily attendance'}`;
    },
    clear() {
      clearTimeout(timer);
      line = '';
      show('idle', '');
      $('hero-title').textContent = '';
      document.title = 'MACHAi HR';
    },
  };
}
