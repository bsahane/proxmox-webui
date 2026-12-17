import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Product name shown in the masthead, sign-in page and tab title. */
export const APP_NAME = 'Exam Lab';
