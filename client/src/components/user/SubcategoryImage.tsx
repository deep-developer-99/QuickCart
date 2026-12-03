import { useEffect, useState } from "react";
import { createCloudinarySrcSet, optimizeCloudinaryImageUrl } from "../../utils/cloudinaryImage";
import { subcategoryInitials } from "../../utils/subcategoryInitials";

export default function SubcategoryImage({
  name,
  image,
  className = "subcategory-image",
  lazy = true,
  optimize = true,
}: {
  name: unknown;
  image?: string | null;
  className?: string;
  lazy?: boolean;
  optimize?: boolean;
}) {
  const source = typeof image === "string" ? image.trim() : "";
  const [failedSource, setFailedSource] = useState<string | null>(null);
  useEffect(() => setFailedSource(null), [source]);
  if (!source || failedSource === source) {
    return <span className={`${className} subcategory-image-fallback`} aria-hidden="true">{subcategoryInitials(name)}</span>;
  }
  return (
    <span className={className} aria-hidden="true">
      <img
        key={source}
        src={optimize ? optimizeCloudinaryImageUrl(source, { width: 160 }) : source}
        srcSet={optimize ? createCloudinarySrcSet(source, [80, 120, 160, 240]) : undefined}
        sizes="80px"
        alt=""
        loading={lazy ? "lazy" : "eager"}
        decoding="async"
        onError={() => setFailedSource(source)}
      />
    </span>
  );
}
