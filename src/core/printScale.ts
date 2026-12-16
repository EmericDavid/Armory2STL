/** In-game height of a human male, in yards: the reference for the Print Scale. */
export const HUMAN_MALE_HEIGHT_YARDS = 2.02;

/**
 * The Print Scale, in millimetres per game yard: one ratio for every Figure,
 * so races keep their in-game proportions.
 *
 * The default prints a human male about 54 mm tall, roughly 1:34.
 * Ticket 06 makes it a choice saved in the Design.
 */
export const DEFAULT_PRINT_SCALE = 54 / HUMAN_MALE_HEIGHT_YARDS;
