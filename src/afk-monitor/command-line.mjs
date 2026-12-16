/**
 * Turning the AFK Monitor command from Settings into a program and its arguments, and back into
 * command lines for Windows and for a POSIX shell.
 */

/**
 * AFK Monitor's own arguments that EDJT passes itself: the journal folder (-j) and file (-s), and
 * -f, which can't go with -s (it asks which journal to watch).
 */
const MANAGED_ARGUMENTS = new Set(['-j', '--journal', '-s', '--setfile', '-f', '--fileselect']);

/**
 * A journal file name as AFK Monitor's -s takes it (it refuses any other), e.g.
 * "Journal.2026-12-11T141508.01.log".
 */
export const JOURNAL_FILE_PATTERN = /^Journal\.\d{4}-\d{2}-\d{2}T\d{6}\.\d{2}\.log$/;

/**
 * Splits a command into its words: spaces separate them, and double quotes keep spaces in one
 * ("C:\Program Files\x.exe"). Backslashes are kept as they are, as Windows paths are full of them.
 * @param {string} command
 * @returns {string[]}
 */
export function splitCommand(command) {
  const words = [];
  let word = '';
  let isInWord = false;
  let isQuoted = false;
  for (const character of String(command ?? '')) {
    if (character === '"') {
      isQuoted = !isQuoted;
      isInWord = true;
    } else if (/\s/.test(character) && !isQuoted) {
      if (isInWord) words.push(word);
      word = '';
      isInWord = false;
    } else {
      word += character;
      isInWord = true;
    }
  }
  if (isInWord) words.push(word);
  return words;
}

/**
 * The first of AFK Monitor's journal arguments in a command's words (EDJT passes those itself), or
 * null. "--setfile=x" counts as --setfile.
 * @param {string[]} words
 */
export function findManagedArgument(words) {
  return words.find((word) => MANAGED_ARGUMENTS.has(word.split('=')[0].toLowerCase())) ?? null;
}

/**
 * The journal file name a running AFK Monitor was given with -s or --setfile, from its command line
 * (however it was quoted), or null.
 * @param {string} commandLine
 */
export function findJournalFileArgument(commandLine) {
  const match = /(?:^|[\s"])(?:-s|--setfile)"?(?:\s+|=)"?(Journal\.\d{4}-\d{2}-\d{2}T\d{6}\.\d{2}\.log)/i.exec(String(commandLine ?? ''));
  return match ? match[1] : null;
}

/**
 * Whether a running AFK Monitor was started in its test mode (-t or --test: Discord messages go to
 * its console), as the development server starts them.
 * @param {string} commandLine
 */
export function hasTestArgument(commandLine) {
  return /(?:^|[\s"])(?:-t|--test)"?(?=\s|$)/.test(String(commandLine ?? ''));
}

/**
 * The arguments for cmd.exe that open the command in a console window of its own (`start`), titled
 * `title`. Every word is quoted, so cmd's special characters (& | < > ^) are taken as they are;
 * double quotes and % can't be (cmd reads %NAME% even inside quotes), so those are refused.
 * @param {string} title
 * @param {string[]} words  the program and its arguments
 * @returns {string}  the whole command line after "cmd.exe" (spawn it with windowsVerbatimArguments)
 */
export function windowCommandLine(title, words) {
  const unsafe = [title, ...words].find((word) => /["%\r\n]/.test(word));
  if (unsafe !== undefined) throw new Error(`AFK Monitor can’t be started in a window with " or % in its command, folder or journal folder (${unsafe}). Turn off Window Mode to run it hidden in EDJT instead.`);
  const quote = (word) => `"${word.replace(/(\\+)$/, '$1$1')}"`;
  // /s: cmd keeps everything between the first and last quote as it is.
  return `/d /s /c "start ${quote(title)} ${words.map(quote).join(' ')}"`;
}

/**
 * One argument quoted for a POSIX shell (in single quotes).
 * @param {string} argument
 */
export function quotePosixArgument(argument) {
  return `'${argument.replace(/'/g, `'\\''`)}'`;
}
