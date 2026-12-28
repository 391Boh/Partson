import { ArrowUpRight, BookOpen, Clock } from "lucide-react";
import BlogCoverImage from "app/components/BlogCoverImage";
import Link from "app/components/SmartLink";
import type { BlogPost } from "app/lib/blog";
import { blogReadingMinutes, formatBlogDate } from "app/lib/blog-presentation";
import { blogPostCover, blogPostPath } from "app/lib/blog-seo";

type Props = {
  post: BlogPost;
  variant?: "featured" | "wide" | "standard";
};

export default function BlogStoryCard({ post, variant = "standard" }: Props) {
  const cover = blogPostCover(post);
  const featured = variant === "featured";
  const panoramic = variant !== "standard";
  const Heading = featured ? "h2" : "h3";
  const date = post.publishedAt || post.createdAt;

  return (
    <Link
      href={blogPostPath(post.slug)}
      className={`blog-story-card${panoramic ? " blog-story-card--wide" : ""}${featured ? " blog-feature" : ""}`}
    >
      <div className="blog-story-image">
        {cover ? (
          <BlogCoverImage
            src={cover.src}
            alt={cover.alt}
            fill
            quality={75}
            loading={featured ? "eager" : "lazy"}
            fetchPriority={featured ? "high" : undefined}
            sizes={panoramic
              ? "(max-width: 767px) 100vw, (max-width: 1440px) 72vw, 960px"
              : "(max-width: 767px) 100vw, (max-width: 1023px) 50vw, (max-width: 1440px) 33vw, 420px"}
          />
        ) : <BookOpen size={56} strokeWidth={1.2} aria-hidden="true" />}
      </div>
      <div className="blog-story-copy">
        <div className="blog-post-meta">
          <time dateTime={date}>{formatBlogDate(date)}</time>
          <span><Clock size={14} aria-hidden="true" />{blogReadingMinutes(post.content)} хв читання</span>
        </div>
        <Heading className="font-display">{post.title}</Heading>
        {panoramic && <p>{post.excerpt}</p>}
        <span className="blog-read-link">
          Читати статтю <ArrowUpRight size={featured ? 22 : 18} aria-hidden="true" />
        </span>
      </div>
    </Link>
  );
}
