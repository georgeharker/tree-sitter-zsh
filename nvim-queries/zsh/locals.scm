; Scopes
(function_definition
  name: (_)) @local.scope

(function_definition
  !name
  body: (_) @local.scope)

; Definitions
(variable_assignment
  name: (variable_name) @local.definition.var)

(function_definition
  name: (word) @local.definition.function)

; References
(variable_name) @local.reference

(word) @local.reference
