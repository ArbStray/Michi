import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { animate, useMotionValue } from 'motion/react';
import { prefersReducedMotion } from '../../hooks/useReducedMotion';
import { SPRING } from '../../motion/tokens';
import { EffortGaugeIcon, effortGaugeParts, type IconProps } from './icons';

/**
 * The effort dial with a needle that moves: when `value` changes, the needle
 * and its filled arc spring there together (SPRING.snappy, no overshoot). A
 * change mid-swing turns the needle from where it is, starting at rest:
 * SPRING.snappy is time-defined (visualDuration), and motion gives such
 * springs no inherited velocity. The first render is settled (MO-01), and
 * under reduced motion the needle lands at once.
 *
 * React draws the parts once; the spring redraws them without re-rendering,
 * so a render while the needle moves (a streamed reply) cannot set it back.
 */
export function EffortGauge({ value, ...rest }: IconProps & { value: number }) {
  const [initial] = useState(value);
  const fill = useRef<SVGPathElement>(null);
  const needle = useRef<SVGPathElement>(null);
  const shown = useMotionValue(value);

  useEffect(() => shown.on('change', (at) => {
    const parts = effortGaugeParts(at);
    needle.current?.setAttribute('d', parts.needle);
    if (!fill.current) return;
    if (parts.fill) {
      fill.current.setAttribute('d', parts.fill);
      fill.current.removeAttribute('visibility');
    } else fill.current.setAttribute('visibility', 'hidden');
  }), [shown]);

  useLayoutEffect(() => {
    if (shown.get() === value) return;
    if (prefersReducedMotion()) {
      shown.jump(value);
      return;
    }
    // Starts from the needle's current angle; the time-defined spring drops its velocity.
    animate(shown, value, SPRING.snappy);
  }, [shown, value]);

  useEffect(() => () => shown.stop(), [shown]);

  return <EffortGaugeIcon {...rest} value={value} drawn={initial} fillRef={fill} needleRef={needle} />;
}
