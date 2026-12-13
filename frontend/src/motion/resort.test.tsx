import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DUR, EASE } from './tokens';
import { RESORT_FROZEN, RESORT_INSTANT, RESORT_MOVE, useResortMotion, type ResortMotion } from './resort';

function Probe({ order, frozen, onRender }: { order: string; frozen?: boolean; onRender: (motion: ResortMotion) => void }) {
  const motion = useResortMotion(order, frozen);
  onRender(motion);
  return <div data-testid="list" {...motion.listProps} />;
}

describe('useResortMotion', () => {
  it('glides rows on the layout move token when the order changes away from the pointer', () => {
    let last!: ResortMotion;
    const { rerender } = render(<Probe order="a,b,c" onRender={(m) => { last = m; }} />);
    expect(last.dependency).toBe('a,b,c');
    expect(last.transition).toBe(RESORT_MOVE);
    expect(RESORT_MOVE).toEqual({ layout: { duration: DUR.move, ease: EASE.drawer } });
    rerender(<Probe order="c,a,b" onRender={(m) => { last = m; }} />);
    expect(last.dependency).toBe('c,a,b');
    expect(last.transition).toBe(RESORT_MOVE);
  });

  it('re-sorts at once under the pointer, without a dependency change that would make motion measure', () => {
    let last!: ResortMotion;
    const { rerender, getByTestId } = render(<Probe order="a,b,c" onRender={(m) => { last = m; }} />);
    const list = getByTestId('list');
    fireEvent.pointerEnter(list);
    rerender(<Probe order="c,a,b" onRender={(m) => { last = m; }} />);
    expect(last.dependency).toBe(RESORT_FROZEN);
    expect(last.transition).toBe(RESORT_INSTANT);
    expect(RESORT_INSTANT).toEqual({ layout: { duration: 0 } });
    fireEvent.pointerLeave(list);
    rerender(<Probe order="b,c,a" onRender={(m) => { last = m; }} />);
    expect(last.dependency).toBe('b,c,a');
    expect(last.transition).toBe(RESORT_MOVE);
  });

  it('re-sorts at once when the change is the user’s (frozen), and hovering never re-renders', () => {
    let renders = 0;
    let last!: ResortMotion;
    const { rerender, getByTestId } = render(<Probe order="a,b" frozen onRender={(m) => { renders += 1; last = m; }} />);
    expect(last.dependency).toBe(RESORT_FROZEN);
    expect(last.transition).toBe(RESORT_INSTANT);
    rerender(<Probe order="b,a" onRender={(m) => { renders += 1; last = m; }} />);
    expect(last.dependency).toBe('b,a');
    const before = renders;
    fireEvent.pointerEnter(getByTestId('list'));
    fireEvent.pointerLeave(getByTestId('list'));
    expect(renders).toBe(before);
  });
});
