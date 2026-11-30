import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * A message for the user from an error thrown by the API client.
 * ApiError carries the server's JSON body in `data`; a fetch TypeError means
 * the request never reached the server.
 */
export function getErrorMessage(error: any): string {
  if (error instanceof TypeError) return "Could not reach the server. Check your connection.";
  return (
    error?.data?.error ||
    error?.data?.message ||
    error?.response?.data?.error ||
    error?.response?.data?.message ||
    error?.error ||
    error?.message ||
    "An unexpected error occurred"
  );
}
