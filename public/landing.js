// The scene around the sign-in form: a greeting for the time of day and a cat that reacts to the form.
const SAYS = {
  idle: 'Hello there!', email: 'Who is it?', password: 'I’m not looking!',
  peek: 'Okay, one little peek.', oops: 'Hmm, try that again.', poke: 'Meow!',
};
const LOOK = 9; // how far the eyes move, in drawing units

export function partOfDay(hour) {
  if (hour >= 5 && hour < 12) return ['morning', 'Good morning!'];
  if (hour >= 12 && hour < 17) return ['day', 'Good afternoon!'];
  if (hour >= 17 && hour < 20) return ['evening', 'Good evening!'];
  return ['night', 'Good evening!'];
}

/** Makes a cat's eyes follow the pointer over `area`. Returns the function that points them at a spot. */
export function followPointer(area, cat) {
  function look(x, y) {
    const box = cat.getBoundingClientRect();
    const dx = x - (box.left + box.width / 2);
    const dy = y - (box.top + box.height / 2);
    const far = Math.max(Math.hypot(dx, dy), 120);
    cat.style.setProperty('--look-x', `${(dx / far) * LOOK}px`);
    cat.style.setProperty('--look-y', `${(dy / far) * LOOK}px`);
  }
  area.addEventListener('pointermove', (e) => look(e.clientX, e.clientY));
  return look;
}

export function createLanding($) {
  const scene = $('sign-in');
  const form = $('sign-in-form');
  const cat = $('cat');
  const toggle = $('show-password');
  const { password } = form.elements;
  const look = followPointer(scene, cat);
  let timer;

  function show(mood) {
    scene.dataset.mood = mood;
    $('cat-says').textContent = SAYS[mood];
  }
  function follow() {
    clearTimeout(timer);
    const active = document.activeElement;
    if (active === password || active === toggle) show(password.type === 'text' ? 'peek' : 'password');
    else show(active?.name === 'email' ? 'email' : 'idle');
    if (form.contains(active)) {
      const box = active.getBoundingClientRect();
      look(box.left + box.width / 2, box.top);
    }
  }
  function briefly(mood) {
    show(mood);
    clearTimeout(timer);
    timer = setTimeout(follow, 1800);
  }
  function reveal(visible) {
    password.type = visible ? 'text' : 'password';
    toggle.textContent = visible ? 'Hide' : 'Show';
    toggle.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
  }

  form.addEventListener('focusin', follow);
  form.addEventListener('focusout', () => setTimeout(follow)); // once the next field has focus
  toggle.onclick = () => { reveal(password.type === 'password'); follow(); };
  cat.onclick = () => briefly('poke');

  return {
    open() {
      const [time, greeting] = partOfDay(new Date().getHours());
      document.documentElement.dataset.time = time; // picks the sky colors
      $('greeting').textContent = greeting;
      reveal(false);
      follow();
    },
    oops: () => briefly('oops'),
  };
}
