type AvatarProps = { initials: string; avatarUrl: string | null; className?: string; title?: string };

export function Avatar({ initials, avatarUrl, className = "av", title }: AvatarProps) {
  return (
    <span className={avatarUrl ? `${className} pic` : className} title={title}>
      {initials}
      {avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={avatarUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
      ) : null}
    </span>
  );
}
