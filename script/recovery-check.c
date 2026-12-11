#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <tree_sitter/api.h>

extern const TSLanguage *tree_sitter_zsh(void);
extern uint32_t zsh_check_action_entries(void);

static uint32_t max_slices;
static uint64_t max_subtrees;
static uint64_t work[5];

void zsh_check_recovery_work(unsigned kind, uint64_t count) {
    work[kind] += count;
}

static void log_work(void *payload, TSLogType type, const char *message) {
    (void)payload;
    (void)message;
    work[type == TSLogTypeLex ? 2 : 3]++;
}

void zsh_check_recovery_slices(uint32_t slices, uint64_t subtrees) {
    if (slices > max_slices)
        max_slices = slices;
    if (subtrees > max_subtrees)
        max_subtrees = subtrees;
}

int main(int argc, char **argv) {
    if (argc != 2 || zsh_check_action_entries() != strtoul(argv[1], NULL, 10)) {
        fprintf(
            stderr,
            "Action entry count differs from C sizeof: actual=%u expected=%s\n",
            zsh_check_action_entries(), argc == 2 ? argv[1] : "missing");
        return 1;
    }
    TSParser *parser = ts_parser_new();
    if (!ts_parser_set_language(parser, tree_sitter_zsh()))
        return 2;
    ts_parser_set_logger(parser, (TSLogger){.log = log_work});
    const char *suffixes[] = {"", " | )", " \\", " \""};
    const char *commands[] = {"cat \"$x\"", "cat \"${x[1]}\"", "cat \"$x\""};
    unsigned failures = 0;
    for (unsigned family = 0; family < 3; family++) {
        // Keep the indexed family within the same 16 KiB input budget.
        for (unsigned count = 64; count <= (family == 1 ? 512 : 1024);
             count *= 2) {
            char source[16385] = "x=1; ";
            if (family == 2)
                strcpy(source, "cat <<A | ");
            for (unsigned i = 0; i < count; i++) {
                if (i)
                    strcat(source, " | ");
                strcat(source, commands[family]);
            }
            if (family == 2)
                strcat(source, " <<B");
            size_t length = strlen(source);
            for (unsigned ending = 0; ending < 4; ending++) {
                strcpy(source + length, suffixes[ending]);
                if (family == 2)
                    strcat(source, "\none\nA\ntwo\nB\n");
                max_slices = 0;
                max_subtrees = 0;
                memset(work, 0, sizeof(work));
                ts_parser_reset(parser);
                TSTree *tree = ts_parser_parse_string(parser, NULL, source,
                                                      (uint32_t)strlen(source));
                if (!tree)
                    return 2;
                bool error = ts_node_has_error(ts_tree_root_node(tree));
                // Each accepted stack path walks its pending subtrees. Both the
                // path count and total work must stay bounded as the pipeline
                // grows.
                bool ok = max_slices <= 4 && max_subtrees <= 8 * count + 32 &&
                          work[0] <= 100 * count + 1000 &&
                          work[1] <= 100 * count + 1000 &&
                          work[3] <= 100 * count + 1000 &&
                          work[4] <= 200 * count + 1000;
                if (ending == 0)
                    ok = ok && !error;
                if (ending == 1 || ending == 3)
                    ok = ok && error;
                printf("family=%u commands=%u ending=%u slices=%u "
                       "subtrees=%" PRIu64 " stack=%" PRIu64
                       " children=%" PRIu64 " lex=%" PRIu64 " parse=%" PRIu64
                       " advances=%" PRIu64 " %s\n",
                       family, count, ending, max_slices, max_subtrees, work[0],
                       work[1], work[2], work[3], work[4],
                       ok ? "PASS" : "FAIL");
                failures += !ok;
                ts_tree_delete(tree);
            }
        }
    }
    ts_parser_delete(parser);
    return failures ? 1 : 0;
}
