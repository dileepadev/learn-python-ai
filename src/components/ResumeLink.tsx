import { useEffect, useState } from "react";
import { getProgress } from "../lib/progress";
import { ChevronRight } from "./icons";

export interface ResumeLesson {
  id: string;
  title: string;
  href: string;
}

/**
 * The home page's main call to action. A new reader is sent to lesson 1; a
 * returning one goes back to the lesson they had open, or to the next
 * unfinished one if they completed it.
 */
export default function ResumeLink({ lessons }: { lessons: ResumeLesson[] }) {
  const [resume, setResume] = useState<ResumeLesson | null>(null);

  useEffect(() => {
    const { lastVisited, completed } = getProgress();
    const index = lessons.findIndex((lesson) => lesson.id === lastVisited);
    if (index === -1) return;
    const done = new Set(completed);
    setResume(lessons.slice(index).find((lesson) => !done.has(lesson.id)) ?? null);
  }, [lessons]);

  const target = resume ?? lessons[0];
  if (!target) return null;

  return (
    <a
      href={target.href}
      className="inline-flex items-center gap-2 rounded-xl px-5 py-3 text-[15px] font-semibold transition-transform active:scale-95"
      style={{ background: "var(--accent)", color: "var(--accent-contrast)" }}
    >
      {resume ? `Continue: ${resume.title}` : "Start with lesson 1"} <ChevronRight width={16} height={16} />
    </a>
  );
}
