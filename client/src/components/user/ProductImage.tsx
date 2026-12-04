import { useEffect, useState } from "react";
import { createCloudinarySrcSet, optimizeCloudinaryImageUrl } from "../../utils/cloudinaryImage";
import { subcategoryInitials } from "../../utils/subcategoryInitials";

type Props = {
  name: string;
  image?: string | null;
  className: string;
  alt?: string;
  lazy?: boolean;
  optimize?: boolean;
  sizes?: string;
  srcSetWidths?: number[];
};

export default function ProductImage({ name, image, className, alt = "", lazy = true, optimize = true, sizes, srcSetWidths = [120, 180, 240, 360] }: Props) {
  const source = typeof image === "string" ? image.trim() : "";
  const validSource = (() => { try { const url = new URL(source); return ["http:", "https:"].includes(url.protocol) && Boolean(url.hostname); } catch { return false; } })();
  const [failedSource, setFailedSource] = useState<string | null>(null);
  useEffect(() => setFailedSource(null), [source]);
  if (!validSource || failedSource === source) {
    return <span className={`${className} product-image-fallback`} aria-label={alt || name}>{subcategoryInitials(name)}</span>;
  }
  return <img key={source} className={className} src={optimize ? optimizeCloudinaryImageUrl(source, { width: srcSetWidths.at(-1) ?? 360 }) : source} srcSet={optimize ? createCloudinarySrcSet(source, srcSetWidths) : undefined} sizes={sizes} alt={alt} loading={lazy ? "lazy" : "eager"} decoding="async" onError={() => setFailedSource(source)} />;
}
