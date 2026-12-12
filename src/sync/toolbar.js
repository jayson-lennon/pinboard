// The sync slice's toolbar slot: the role control. It reads the page's role and, on a
// follower, claims leadership when clicked. A leader's click does nothing — there is no
// leadership to take — and the button says so in its tooltip.
//
// The control carries data-live: the follower gate stops every pointer event on a follower
// before any slice sees it, and this is one of the two controls that must still work.
export function mountSyncToolbar(toolbar, { onClaim }) {
  const sep = document.createElement('div');
  sep.className = 'tool-sep';
  toolbar.appendChild(sep);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tool-btn role-btn';
  btn.dataset.action = 'role';
  btn.dataset.live = '';
  btn.addEventListener('click', () => onClaim());
  toolbar.appendChild(btn);

  return {
    el: btn,
    setRole(isLeader) {
      btn.textContent = isLeader ? 'Leader' : 'Follower';
      btn.classList.toggle('active', isLeader);
      btn.title = isLeader
        ? 'This page is the leader: its edits are saved. Other open pages follow it.'
        : 'This page is a follower: it follows the leader\'s tab and camera and cannot edit. Click to take leadership.';
      btn.setAttribute('aria-pressed', String(isLeader));
    },
  };
}
