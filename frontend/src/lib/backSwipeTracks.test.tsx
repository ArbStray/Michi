import { panelTrack, SLIDE_MS } from './backSwipeTracks';

it('reveals the destination on release while an inert copy slides from the finger position', () => {
  const panel = document.createElement('div');
  panel.innerHTML = '<div inert>Leaving</div><div hidden>Hidden pane</div><div class="later">Off screen</div>';
  panel.lastElementChild!.getBoundingClientRect = () => new DOMRect(150, 900, 390, 40);
  document.body.append(panel);
  panel.getBoundingClientRect = () => new DOMRect(150, 0, 390, 700);
  const original = Element.prototype.animate;
  const animation = { onfinish: () => {} };
  const animate = vi.fn(() => animation);
  Element.prototype.animate = animate as unknown as Element['animate'];
  try {
    const track = panelTrack({ panel: () => panel, exit: 'slide' }, () => { panel.textContent = 'Destination'; })!;
    track.move(150); track.commit();
    expect(panel.textContent).toBe('Destination');
    const copy = panel.nextElementSibling!;
    expect(copy.textContent).toBe('Leaving');
    expect(copy.hasAttribute('inert')).toBe(true);
    expect(animate).toHaveBeenCalledWith([{ transform: 'translateX(150px)' }, { transform: 'translateX(390px)' }], expect.objectContaining({ duration: SLIDE_MS }));
    animation.onfinish();
    expect(copy.isConnected).toBe(false);
  } finally { Element.prototype.animate = original; panel.remove(); }
});
