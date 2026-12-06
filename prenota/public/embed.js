// When the booking pages are shown inside the website (a frame on /visite/), they leave out their own
// header and footer, and tell the website their height, so the frame fits them without a scroll bar.
(() => {
  if (window.self === window.top) return;
  document.documentElement.classList.add('embedded');
  const send = loaded => parent.postMessage({ bookingHeight: document.body.scrollHeight, bookingLoaded: loaded }, '*');
  addEventListener('DOMContentLoaded', () => {
    new ResizeObserver(() => send(false)).observe(document.body);
    send(true); // a new page (e.g. the confirmation): the website scrolls back to the top of the frame
  });
})();
