// Check token behavior and the locale-call cost of ordinary ASCII names.
#include <locale.h>
#include <stdint.h>
#include <stdio.h>
#include <wctype.h>

static unsigned ascii_calls, unicode_calls;
static void count(wint_t c) {
    if (c < 128)
        ascii_calls++;
    else
        unicode_calls++;
}
static int tracked_space(wint_t c) {
    count(c);
    return iswspace(c);
}
static int tracked_alpha(wint_t c) {
    count(c);
    return iswalpha(c);
}
static int tracked_alnum(wint_t c) {
    count(c);
    return iswalnum(c);
}
#define iswspace tracked_space
#define iswalpha tracked_alpha
#define iswalnum tracked_alnum
#ifndef ZSH_SCANNER_SOURCE
#define ZSH_SCANNER_SOURCE "../src/scanner.c"
#endif
#include ZSH_SCANNER_SOURCE
#undef iswspace
#undef iswalpha
#undef iswalnum

typedef struct {
    TSLexer lexer;
    const int32_t *source;
    unsigned position, end;
} Input;
static void move(TSLexer *lexer, bool skip) {
    (void)skip;
    Input *input = (Input *)lexer;
    if (lexer->lookahead)
        input->position++;
    lexer->lookahead = input->source[input->position];
}
static void mark(TSLexer *lexer) {
    ((Input *)lexer)->end = ((Input *)lexer)->position;
}
static uint32_t column(TSLexer *lexer) { return ((Input *)lexer)->position; }
static bool eof(const TSLexer *lexer) { return !lexer->lookahead; }
static bool range_start(const TSLexer *lexer) {
    (void)lexer;
    return false;
}
static bool token(const int32_t *source, bool expected, unsigned end) {
    Input input = {.source = source,
                   .lexer = {.lookahead = source[0],
                             .advance = move,
                             .mark_end = mark,
                             .get_column = column,
                             .eof = eof,
                             .is_at_included_range_start = range_start}};
    bool valid[ERROR_RECOVERY + 1] = {false};
    valid[SIMPLE_VARIABLE_NAME] = true;
    void *scanner = tree_sitter_zsh_external_scanner_create();
    bool found =
        tree_sitter_zsh_external_scanner_scan(scanner, &input.lexer, valid);
    tree_sitter_zsh_external_scanner_destroy(scanner);
    return found == expected &&
           (!found || (input.lexer.result_symbol == SIMPLE_VARIABLE_NAME &&
                       input.end == end));
}
int main(void) {
    setlocale(LC_CTYPE, "");
    unsigned failures = 0;
    for (int32_t c = 0; c < 128; c++) {
        failures += is_space(c) != !!iswspace(c);
        failures += is_alpha(c) != !!iswalpha(c);
        failures += is_alnum(c) != !!iswalnum(c);
    }
    const int32_t non_ascii[] = {0xe9, 0x3b1, 0x4e2d, 0xa0, 0x2003, 0x2028};
    for (unsigned i = 0; i < sizeof(non_ascii) / sizeof(*non_ascii); i++) {
        int32_t c = non_ascii[i];
        failures += is_space(c) != !!iswspace(c);
        failures += is_alpha(c) != !!iswalpha(c);
        failures += is_alnum(c) != !!iswalnum(c);
    }
    ascii_calls = unicode_calls = 0;
    for (int32_t c = 1; c < 128; c++) {
        int32_t source[] = {c, 0};
        failures += !token(source, iswalpha(c) || c == '_', 1);
    }
    const int32_t name[] = {' ', '\t', 'A', 'b', '_', '9', 0};
    failures += !token(name, true, 6);
    unsigned ordinary_calls = ascii_calls;
    const int32_t greek[] = {0x3b1, 0x3b2, 0};
    failures += !token(greek, iswalpha(greek[0]) != 0, 2);
    if (!unicode_calls) {
        fprintf(stderr, "Non-ASCII input bypassed locale classification\n");
        failures++;
    }
    if (ordinary_calls) {
        fprintf(
            stderr,
            "ASCII names made %u wide-character locale calls; expected zero\n",
            ordinary_calls);
        failures++;
    }
    printf("scanner characters: token failures=%u ASCII locale calls=%u "
           "Unicode locale calls=%u\n",
           failures, ordinary_calls, unicode_calls);
    return failures ? 1 : 0;
}
