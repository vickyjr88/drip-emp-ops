"use client";

/** A product photo beside an item: tap it to see it full size. With no photo, the product's initial holds its place. */
import { useState } from 'react';
import { ImageLightbox } from './image-lightbox';
import './items.css';

export function ItemThumb({ src, name, small = false }: { src: string | null | undefined; name: string; small?: boolean }) {
  const [open, setOpen] = useState(false);
  const size = small ? ' is-small' : '';
  if (!src) {
    return <span className={`item-thumb is-empty${size}`} aria-hidden="true">{(name || '?').trim().charAt(0).toUpperCase()}</span>;
  }
  return (
    <>
      <button type="button" className={`item-thumb${size}`} onClick={() => setOpen(true)} aria-label={`See the photo of ${name}`}>
        <img src={src} alt="" loading="lazy" />
      </button>
      {open ? <ImageLightbox src={src} alt={name} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
