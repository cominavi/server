import React from "react";

type RichProps = {
  /** A copy string with the marks that `site-copy/types.ts` describes. */
  children?: string;
  /**
   * The same string as a prop. An `.astro` page must use it: Astro hands a
   * component its children as rendered HTML, not as a string.
   */
  text?: string;
  /** Renders a `{{…}}` span. Without it the span is plain text. */
  live?: (content: React.ReactNode, key: number) => React.ReactNode;
  /** Class of a `[[…]]` group that never breaks. */
  groupClassName?: string;
};

const marks = /(\{\{.*?\}\}|\[\[.*?\]\]|<<.*?>>|\|)/;

/**
 * Renders copy marks: `|` as `<wbr>`, `{{…}}` through `live`, `[[…]]` as a
 * group that stays on one line, and `<<…>>` as an English name.
 */
export function Rich({
  children,
  text,
  live,
  groupClassName = "nowrap",
}: RichProps): React.ReactNode {
  return (text ?? children ?? "")
    .split(marks)
    .filter((part) => part !== "")
    .map((part, index) => {
      if (part === "|") return <wbr key={index} />;
      const inner = part.slice(2, -2);
      if (part.startsWith("{{")) {
        const content = <Rich live={live}>{inner}</Rich>;
        return live ? (
          live(content, index)
        ) : (
          <React.Fragment key={index}>{content}</React.Fragment>
        );
      }
      if (part.startsWith("[[")) {
        return (
          <span className={groupClassName} key={index}>
            <Rich live={live}>{inner}</Rich>
          </span>
        );
      }
      if (part.startsWith("<<")) {
        return (
          <span lang="en" key={index}>
            {inner}
          </span>
        );
      }
      return <React.Fragment key={index}>{part}</React.Fragment>;
    });
}

/** A copy string without its marks, for attributes and plain text. */
export function plainCopy(text: string): string {
  return text.replace(/\{\{|\}\}|\[\[|\]\]|<<|>>|\|/g, "");
}
