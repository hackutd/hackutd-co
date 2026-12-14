"use client";

import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { useRef } from "react";
import { useIsMobile } from "@/app/hooks/useIsMobile";
import { usePrefersReducedMotion } from "@/app/hooks/usePrefersReducedMotion";
import { configureScrollTrigger } from "@/app/lib/scrollTrigger";
import { buildStarPoints } from "../background/starGeometry";
import {
  COMET_TUNING,
  HERO_SCENE_SCROLL,
  MOBILE_SCRUB,
  MOBILE_RIBBON_SAMPLES,
} from "./sceneConfig";
import {
  buildRibbonSegmentPath,
  clamp,
  interpolateSpineSample,
  precomputeSpineSamples,
  roundCoord,
} from "./cometGeometry";
import { renderCometGlowImage } from "./cometGlowImage";

const VIEW_BOX = { width: 1440, height: 900 } as const;

configureScrollTrigger();

export default function CometAnimation() {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const spineRef = useRef<SVGPathElement>(null);
  const revealMaskPathRef = useRef<SVGPathElement>(null);
  const cometGlowRef = useRef<SVGPathElement>(null);
  const cometGlowImageRef = useRef<SVGImageElement>(null);
  const gradientRef = useRef<SVGLinearGradientElement>(null);
  const starRef = useRef<SVGGElement>(null);

  const isMobile = useIsMobile();
  const prefersReducedMotion = usePrefersReducedMotion();

  useGSAP(
    () => {
      const spine = spineRef.current;
      const revealMaskPath = revealMaskPathRef.current;
      const cometGlow = cometGlowRef.current;
      const cometGlowImage = cometGlowImageRef.current;
      const gradient = gradientRef.current;
      const star = starRef.current;
      const wrapper = wrapperRef.current;

      if (
        !spine ||
        !revealMaskPath ||
        !gradient ||
        (!cometGlow && !cometGlowImage) ||
        !star ||
        !wrapper
      ) {
        return;
      }

      const trigger = wrapper.closest("section") ?? wrapper.parentElement;
      if (!trigger) {
        return;
      }

      const sampleCount = isMobile
        ? MOBILE_RIBBON_SAMPLES
        : COMET_TUNING.ribbon.samples;
      const scrubValue = isMobile ? MOBILE_SCRUB : HERO_SCENE_SCROLL.scrub;

      const spineLength = spine.getTotalLength();
      const spineSamples = precomputeSpineSamples(
        spine,
        spineLength,
        sampleCount,
      );
      const fullRibbonPath = buildRibbonSegmentPath(
        spineSamples,
        spineLength,
        0,
      );
      cometGlow?.setAttribute("d", fullRibbonPath);

      if (cometGlowImage) {
        // The stops are CSS variables; the canvas needs what they resolve to.
        const stops = Array.from(gradient.querySelectorAll("stop"), (stop) => ({
          offset: parseFloat(stop.getAttribute("offset") ?? "0") / 100,
          color: getComputedStyle(stop).stopColor,
        }));
        const glow = renderCometGlowImage(
          fullRibbonPath,
          { ...COMET_TUNING.gradient, stops },
          VIEW_BOX.width,
          VIEW_BOX.height,
          COMET_TUNING.glow.blurStdDev,
        );

        if (glow) {
          cometGlowImage.setAttribute("href", glow.href);
          cometGlowImage.setAttribute("x", `${glow.x}`);
          cometGlowImage.setAttribute("y", `${glow.y}`);
          cometGlowImage.setAttribute("width", `${glow.width}`);
          cometGlowImage.setAttribute("height", `${glow.height}`);
        }
      }

      const setReveal = (progress: number) => {
        const p = clamp(progress, 0, 1);
        const headDistance = (1 - p) * spineLength;
        const revealPath = buildRibbonSegmentPath(
          spineSamples,
          spineLength,
          headDistance,
        );

        revealMaskPath.setAttribute("d", revealPath);

        const head = interpolateSpineSample(
          spineSamples,
          spineLength,
          headDistance,
        );
        star.setAttribute(
          "transform",
          `translate(${roundCoord(head.x)}, ${roundCoord(head.y)})`,
        );
        star.setAttribute("opacity", p <= 0 ? "0" : "1");
      };

      if (prefersReducedMotion) {
        setReveal(1);
        return;
      }

      setReveal(COMET_TUNING.animation.initialProgress);

      const revealState = {
        progress: COMET_TUNING.animation.initialProgress,
      };

      const revealTimeline = gsap.timeline({
        scrollTrigger: {
          trigger,
          start: HERO_SCENE_SCROLL.start,
          end: HERO_SCENE_SCROLL.end,
          scrub: scrubValue,
        },
      });

      revealTimeline.to(
        revealState,
        {
          progress: 1,
          duration: COMET_TUNING.animation.duration,
          ease: "none",
          onUpdate: () => {
            setReveal(revealState.progress);
          },
        },
        0,
      );

    },
    {
      scope: wrapperRef,
      dependencies: [isMobile, prefersReducedMotion],
      // As with the trail background: a breakpoint cross rebuilds the reveal, so
      // the previous timeline must be reverted instead of stacking.
      revertOnUpdate: true,
    },
  );

  return (
    <div
      ref={wrapperRef}
      className="pointer-events-none h-full w-full overflow-hidden"
    >
      <svg
        viewBox={`0 0 ${VIEW_BOX.width} ${VIEW_BOX.height}`}
        preserveAspectRatio="xMidYMid slice"
        className="h-full w-full"
        aria-hidden="true"
      >
        <defs>
          {/* Fills the glow path on phones, and is the source of the colours
              for the pre-blurred glow image on desktop. */}
          <linearGradient
            ref={gradientRef}
            id="cometGradient"
            x1={COMET_TUNING.gradient.x1}
            y1={COMET_TUNING.gradient.y1}
            x2={COMET_TUNING.gradient.x2}
            y2={COMET_TUNING.gradient.y2}
            gradientUnits="userSpaceOnUse"
          >
            {COMET_TUNING.gradient.stops.map((stop) => (
              <stop
                key={stop.offset}
                offset={stop.offset}
                stopColor={stop.color}
              />
            ))}
          </linearGradient>

          <mask id="cometRevealMask" maskUnits="userSpaceOnUse">
            <rect
              x="0"
              y="0"
              width={VIEW_BOX.width}
              height={VIEW_BOX.height}
              fill="black"
            />
            <path ref={revealMaskPathRef} d="" fill="white" />
          </mask>
        </defs>

        <path ref={spineRef} d={COMET_TUNING.spine} fill="none" opacity="0" />

        <g mask="url(#cometRevealMask)">
          {isMobile ? (
            <path
              ref={cometGlowRef}
              d=""
              fill="url(#cometGradient)"
              opacity={0.15}
            />
          ) : (
            // The blurred glow as an image, drawn once in the effect above. A
            // live feGaussianBlur here is re-run for the whole viewport every
            // time the mask moves, which held Safari near 23fps.
            <image
              ref={cometGlowImageRef}
              preserveAspectRatio="none"
              opacity={COMET_TUNING.glow.opacity}
            />
          )}
        </g>

        <g
          ref={starRef}
          transform={`translate(${COMET_TUNING.gradient.x2}, ${COMET_TUNING.gradient.y2})`}
          opacity="0"
        >
          <polygon points={buildStarPoints()} fill="var(--color-amber)" />
        </g>
      </svg>
    </div>
  );
}
