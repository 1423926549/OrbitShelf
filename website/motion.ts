import type { RefObject } from 'react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { useGSAP } from '@gsap/react'

gsap.registerPlugin(ScrollTrigger, useGSAP)

export function useSky(root: RefObject<HTMLDivElement | null>) {
  useGSAP(
    () => {
      const mm = gsap.matchMedia()
      mm.add('(prefers-reduced-motion: no-preference)', () => {
        const hero = root.current!.querySelector<HTMLElement>('.hero')!
        const satellites = gsap.utils.toArray<HTMLElement>('.sat')
        gsap
          .timeline({ defaults: { ease: 'power3.out' } })
          .from('.intro > *', {
            y: 20,
            opacity: 0,
            duration: 0.74,
            stagger: 0.075,
            clearProps: 'opacity,transform',
          })
          .from(
            satellites,
            { scale: 0.65, opacity: 0, duration: 0.8, stagger: 0.08, ease: 'back.out(1.5)' },
            0.15,
          )

        const flight = gsap.timeline({ repeat: -1, yoyo: true })
        satellites.forEach((sat, i) => {
          flight.to(
            sat,
            { y: i % 2 ? 9 : -8, rotation: i % 2 ? -4 : 4, duration: 3 + i * 0.27, ease: 'sine.inOut' },
            0,
          )
        })
        flight.fromTo(
          '.stars i',
          { opacity: 0.18 },
          { opacity: 1, duration: 1.8, stagger: { amount: 2.2, from: 'random' }, ease: 'sine.inOut' },
          0,
        )
        const glint = gsap
          .timeline({ repeat: -1, repeatDelay: 5, delay: 1 })
          .fromTo(
            '.ring path',
            { strokeDashoffset: 90 },
            { strokeDashoffset: -1000, duration: 2.8, ease: 'power1.inOut' },
          )
        ScrollTrigger.create({
          trigger: hero,
          start: 'top bottom',
          end: 'bottom top',
          onToggle: ({ isActive }) => {
            flight.paused(!isActive)
            glint.paused(!isActive)
          },
        })
        gsap.to('.space', {
          yPercent: 12,
          ease: 'none',
          scrollTrigger: {
            trigger: hero,
            start: 'top top',
            end: 'bottom top',
            scrub: 0.4,
          },
        })
        gsap.from('.feature', {
          y: 22,
          duration: 0.64,
          stagger: 0.1,
          ease: 'power2.out',
          scrollTrigger: { trigger: '.features', start: 'clamp(top 80%)', once: true },
        })
        gsap.from('.screen', {
          y: 42,
          rotateX: 8,
          duration: 0.95,
          ease: 'power2.out',
          clearProps: 'transform',
          scrollTrigger: { trigger: '.screen', start: 'clamp(top 90%)', once: true },
        })
      })
      mm.add('(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)', () => {
        const hero = root.current!.querySelector<HTMLElement>('.hero')!
        const x = gsap.quickTo('.satellites', 'x', { duration: 0.85, ease: 'power2.out' })
        const y = gsap.quickTo('.satellites', 'y', { duration: 0.85, ease: 'power2.out' })
        function onMove(e: MouseEvent) {
          const rect = hero.getBoundingClientRect()
          x((e.clientX / rect.width - 0.5) * 22)
          y(((e.clientY - rect.top) / rect.height - 0.5) * 16)
        }
        function reset() {
          x(0)
          y(0)
        }
        hero.addEventListener('mousemove', onMove)
        hero.addEventListener('mouseleave', reset)
        return () => {
          hero.removeEventListener('mousemove', onMove)
          hero.removeEventListener('mouseleave', reset)
        }
      })
      return () => mm.revert()
    },
    { scope: root },
  )
}
