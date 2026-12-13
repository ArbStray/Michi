import { coverFrom, holdOrigin, moveFrom, originBox, panelFrom } from './zoomFromOrigin';

/** Where a box's corners land under a transform about its centre. */
function land(box: { left: number; top: number; width: number; height: number }, transform: string) {
  const m = transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([-\d.]+)\)/)!;
  const [dx, dy, s] = m.slice(1).map(Number);
  const cx = box.left + box.width / 2 + dx;
  const cy = box.top + box.height / 2 + dy;
  return { left: cx - (box.width * s) / 2, top: cy - (box.height * s) / 2, width: box.width * s, height: box.height * s };
}

describe('zoomFromOrigin geometry', () => {
  const fitted = { left: 200, top: 100, width: 800, height: 500 };

  it('lays a picture exactly over a thumbnail of the same shape', () => {
    const thumb = { left: 40, top: 300, width: 160, height: 100 };
    const { transform, clipPath } = coverFrom(thumb, fitted, 4);
    const at = land(fitted, transform);
    expect(at.left).toBeCloseTo(40); expect(at.top).toBeCloseTo(300); expect(at.width).toBeCloseTo(160);
    expect(clipPath).toBe('inset(0px 0px 0px 0px round 20px)');
  });

  it('crops a picture to a square cover thumbnail, as object-fit does', () => {
    const thumb = { left: 40, top: 300, width: 100, height: 100 };
    const { transform, clipPath } = coverFrom(thumb, fitted, 0);
    // Scaled to cover the square: 500 px tall becomes 100, 800 px wide becomes 160, cropped by 30 on each side.
    expect(land(fitted, transform).height).toBeCloseTo(100);
    expect(clipPath).toBe('inset(0px 150px 0px 150px round 0px)');
  });

  it('moves content by its corner, scaled by width', () => {
    const from = { left: 50, top: 60, width: 300, height: 90 };
    const at = land(fitted, moveFrom(from, fitted, true));
    expect(at.left).toBeCloseTo(50); expect(at.top).toBeCloseTo(60); expect(at.width).toBeCloseTo(300);
    expect(land(fitted, moveFrom(from, fitted, false)).width).toBe(800);
  });

  it('starts a panel at the frame, clipped to it, and never clips past its own edge', () => {
    const panel = { left: 100, top: 50, width: 1000, height: 600 };
    expect(panelFrom(panel, { left: 300, top: 400, width: 400, height: 120 }, 2)).toEqual({
      transform: 'translate(200px, 350px)', clipPath: 'inset(0px 600px 480px 0px round 2px)', shift: { x: 200, y: 350 },
    });
    expect(panelFrom(panel, { left: 100, top: 0, width: 1000, height: 900 }, 0).clipPath).toBe('inset(0px 0px 0px 0px round 0px)');
  });
});

describe('zoomFromOrigin origins', () => {
  it('starts only from something on screen', () => {
    const el = document.createElement('img');
    expect(originBox(el)).toBeNull();
    document.body.appendChild(el);
    const rect = (left: number, top: number) => ({ left, top, right: left + 100, bottom: top + 80, width: 100, height: 80, x: left, y: top, toJSON: () => ({}) });
    el.getBoundingClientRect = () => rect(10, 10) as DOMRect;
    expect(originBox(el)).not.toBeNull();
    el.getBoundingClientRect = () => rect(10, window.innerHeight + 5) as DOMRect;
    expect(originBox(el)).toBeNull();
    el.remove();
  });

  it('keeps a thumbnail hidden until the last viewer showing it lets go', () => {
    const el = document.createElement('img');
    const closing = holdOrigin(el);
    const reopened = holdOrigin(el);
    closing();
    closing();
    expect(el.style.visibility).toBe('hidden');
    reopened();
    expect(el.style.visibility).toBe('');
  });
});
