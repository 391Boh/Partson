"use client";

import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, CreditCard, MapPin, Minus, Plus, SearchCheck, Truck } from "lucide-react";
import { HOME_FAQ } from "app/lib/home-faq";

const TOPIC_ICONS = { selection: SearchCheck, payment: CreditCard, pickup: MapPin, delivery: Truck };

function Answer({ answer, link }: Pick<(typeof HOME_FAQ)[number], "answer" | "link">) {
  return (
    <div className="home-faq-answer" data-faq-answer>
      <p>{answer}</p>
      <Link href={link.href} prefetch={false}>
        {link.label} <ArrowRight size={16} aria-hidden="true" />
      </Link>
    </div>
  );
}

// One highlighted answer within an open, ruled list. The reserved height
// keeps the following section still when another answer is selected.
export default function HomeStoreFaq() {
  const [active, setActive] = useState<number | null>(0);
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const items = [...list.querySelectorAll<HTMLElement>("[data-faq-item]")];
    const buttons = [...list.querySelectorAll<HTMLElement>("[data-faq-button]")];
    const answers = [...list.querySelectorAll<HTMLElement>("[data-faq-answer]")];
    const measure = () => {
      const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
      const height = items.reduce((sum, el, index) => {
        const style = getComputedStyle(el);
        return sum + buttons[index].getBoundingClientRect().height
          + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
      }, 0)
        + Math.max(0, ...answers.map((el) => el.scrollHeight))
        + gap * Math.max(0, items.length - 1);
      // scrollHeight rounds answer content to whole pixels; keep a single
      // extra pixel so fractional line boxes cannot move the next section.
      list.style.minHeight = `${Math.ceil(height) + 1}px`;
    };
    const observer = new ResizeObserver(measure);
    // Watch the natural content size, not the animated region on each frame.
    [...buttons, ...answers].forEach((el) => observer.observe(el));
    measure();
    return () => observer.disconnect();
  }, []);

  return (
    <div className="home-store-faq">
      <div ref={listRef} className="home-faq-list flex flex-col">
        {HOME_FAQ.map(({ topic, question, answer, link }, index) => {
          const open = active === index;
          const TopicIcon = TOPIC_ICONS[topic];
          const ToggleIcon = open ? Minus : Plus;
          return (
            <div
              key={topic}
              data-faq-item
              data-open={open}
              className="home-faq-item"
            >
              <h3>
                <button
                  type="button"
                  data-faq-button
                  id={`home-faq-question-${index}`}
                  aria-expanded={open}
                  aria-controls={`home-faq-answer-${index}`}
                  onClick={() => setActive(open ? null : index)}
                  className="home-faq-question"
                >
                  <span
                    aria-hidden="true"
                    className="home-faq-topic"
                  >
                    <TopicIcon size={19} strokeWidth={1.8} />
                  </span>
                  <span className="home-faq-question-label">
                    {question}
                  </span>
                  <span
                    aria-hidden="true"
                    className="home-faq-toggle"
                  >
                    <ToggleIcon size={18} strokeWidth={2.4} />
                  </span>
                </button>
              </h3>
              <div
                id={`home-faq-answer-${index}`}
                role="region"
                aria-labelledby={`home-faq-question-${index}`}
                aria-hidden={!open}
                inert={!open}
                className={`home-faq-answer-region ${open ? "is-open" : ""}`}
              >
                <div className="min-h-0 overflow-hidden">
                  <Answer answer={answer} link={link} />
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <noscript>
        <style>{`.home-faq-list{display:none!important}`}</style>
        {HOME_FAQ.map(({ question, answer, link }) => (
          <div key={question} className="home-store-faq-fallback">
            <h3>{question}</h3>
            <Answer answer={answer} link={link} />
          </div>
        ))}
      </noscript>
    </div>
  );
}
