namespace DshReach.CloudIsolation

inductive Address where
  | publicAddress
  | privateAddress
  deriving DecidableEq

structure Target where
  shapeAllowed : Bool
  address : Address

structure Request where
  present : Bool
  target : Target

structure ObservedResult where
  target : Target
  pageValid : Bool

structure Config where
  serviceFetchEnabled : Bool
  directAllowPrivateDebug : Bool

inductive RequestDecision where
  | skipped
  | permitted
  deriving DecidableEq

inductive ReturnDecision where
  | rejected
  | returned
  deriving DecidableEq

inductive Outcome where
  | skippedAtRequest
  | rejectedAtReturn
  | returned
  deriving DecidableEq

def directAddressAllowed (allowPrivateDebug : Bool) (address : Address) : Bool :=
  allowPrivateDebug || address = Address.publicAddress

def targetAllowedWith (allowPrivateDebug : Bool) (target : Target) : Bool :=
  target.shapeAllowed && directAddressAllowed allowPrivateDebug target.address

def beginRequestWith (allowPrivateDebug : Bool) (enabled : Bool) (request : Request) : RequestDecision :=
  if enabled && request.present && targetAllowedWith allowPrivateDebug request.target then
    .permitted
  else
    .skipped

def commitResultWith (allowPrivateDebug : Bool) (result : ObservedResult) : ReturnDecision :=
  if targetAllowedWith allowPrivateDebug result.target && result.pageValid then
    .returned
  else
    .rejected

def runWith (allowPrivateDebug : Bool) (config : Config) (request : Request) (result : ObservedResult) : Outcome :=
  match beginRequestWith allowPrivateDebug config.serviceFetchEnabled request with
  | .skipped => .skippedAtRequest
  | .permitted =>
      match commitResultWith allowPrivateDebug result with
      | .rejected => .rejectedAtReturn
      | .returned => .returned

def legacyBeginRequest (config : Config) (request : Request) : RequestDecision :=
  beginRequestWith config.directAllowPrivateDebug config.serviceFetchEnabled request

def legacyCommitResult (config : Config) (result : ObservedResult) : ReturnDecision :=
  commitResultWith config.directAllowPrivateDebug result

def cloudBeginRequest (config : Config) (request : Request) : RequestDecision :=
  beginRequestWith false config.serviceFetchEnabled request

def cloudCommitResult (_config : Config) (result : ObservedResult) : ReturnDecision :=
  commitResultWith false result

def cloudRun (config : Config) (request : Request) (result : ObservedResult) : Outcome :=
  runWith false config request result

def privateTarget : Target :=
  { shapeAllowed := true, address := .privateAddress }

def privateRequest : Request :=
  { present := true, target := privateTarget }

def privateResult : ObservedResult :=
  { target := privateTarget, pageValid := true }

theorem legacy_debug_expands_cloud_request_permission :
    legacyBeginRequest { serviceFetchEnabled := true, directAllowPrivateDebug := true } privateRequest = .permitted ∧
    legacyBeginRequest { serviceFetchEnabled := true, directAllowPrivateDebug := false } privateRequest = .skipped := by
  decide

theorem legacy_debug_expands_cloud_return_permission :
    legacyCommitResult { serviceFetchEnabled := true, directAllowPrivateDebug := true } privateResult = .returned ∧
    legacyCommitResult { serviceFetchEnabled := true, directAllowPrivateDebug := false } privateResult = .rejected := by
  decide

theorem private_debug_does_not_expand_cloud_request_permission
    (config : Config) (request : Request) :
    cloudBeginRequest { config with directAllowPrivateDebug := true } request =
      cloudBeginRequest { config with directAllowPrivateDebug := false } request :=
  rfl

theorem private_debug_does_not_expand_cloud_return_permission
    (config : Config) (result : ObservedResult) :
    cloudCommitResult { config with directAllowPrivateDebug := true } result =
      cloudCommitResult { config with directAllowPrivateDebug := false } result :=
  rfl

theorem private_debug_does_not_expand_cloud_outcome
    (config : Config) (request : Request) (result : ObservedResult) :
    cloudRun { config with directAllowPrivateDebug := true } request result =
      cloudRun { config with directAllowPrivateDebug := false } request result :=
  rfl

theorem private_request_rejected
    (config : Config) (request : Request)
    (hprivate : request.target.address = .privateAddress) :
    cloudBeginRequest config request = .skipped := by
  rw [cloudBeginRequest, beginRequestWith, targetAllowedWith, directAddressAllowed, hprivate]
  cases config.serviceFetchEnabled <;> cases request.present <;> cases request.target.shapeAllowed <;> rfl

theorem private_return_rejected
    (config : Config) (result : ObservedResult)
    (hprivate : result.target.address = .privateAddress) :
    cloudCommitResult config result = .rejected := by
  rw [cloudCommitResult, commitResultWith, targetAllowedWith, directAddressAllowed, hprivate]
  cases result.target.shapeAllowed <;> rfl

theorem eligible_public_request_allowed
    (config : Config) (request : Request)
    (henabled : config.serviceFetchEnabled = true)
    (hpresent : request.present = true)
    (hshape : request.target.shapeAllowed = true)
    (hpublic : request.target.address = .publicAddress) :
    cloudBeginRequest config request = .permitted := by
  rw [cloudBeginRequest, beginRequestWith, targetAllowedWith, directAddressAllowed, henabled, hpresent, hshape, hpublic]
  rfl

theorem eligible_public_return_allowed
    (config : Config) (result : ObservedResult)
    (hshape : result.target.shapeAllowed = true)
    (hpublic : result.target.address = .publicAddress)
    (hpage : result.pageValid = true) :
    cloudCommitResult config result = .returned := by
  rw [cloudCommitResult, commitResultWith, targetAllowedWith, directAddressAllowed, hshape, hpublic, hpage]
  rfl

theorem private_request_never_reaches_cloud
    (config : Config) (request : Request) (result : ObservedResult)
    (hprivate : request.target.address = .privateAddress) :
    cloudRun config request result = .skippedAtRequest := by
  rw [cloudRun, runWith, beginRequestWith, targetAllowedWith, directAddressAllowed, hprivate]
  cases config.serviceFetchEnabled <;> cases request.present <;> cases request.target.shapeAllowed <;> rfl

theorem private_return_rejected_end_to_end
    (config : Config) (request : Request) (result : ObservedResult)
    (henabled : config.serviceFetchEnabled = true)
    (hpresent : request.present = true)
    (hrequestShape : request.target.shapeAllowed = true)
    (hrequestPublic : request.target.address = .publicAddress)
    (hreturnPrivate : result.target.address = .privateAddress) :
    cloudRun config request result = .rejectedAtReturn := by
  rw [cloudRun, runWith, beginRequestWith, commitResultWith, targetAllowedWith, directAddressAllowed]
  rw [henabled, hpresent, hrequestShape, hrequestPublic]
  dsimp
  rw [targetAllowedWith, directAddressAllowed, hreturnPrivate]
  cases result.target.shapeAllowed <;> rfl

theorem eligible_public_target_returned
    (config : Config) (request : Request) (result : ObservedResult)
    (henabled : config.serviceFetchEnabled = true)
    (hpresent : request.present = true)
    (hrequestShape : request.target.shapeAllowed = true)
    (hrequestPublic : request.target.address = .publicAddress)
    (hreturnShape : result.target.shapeAllowed = true)
    (hreturnPublic : result.target.address = .publicAddress)
    (hpage : result.pageValid = true) :
    cloudRun config request result = .returned := by
  rw [cloudRun, runWith, beginRequestWith, commitResultWith, targetAllowedWith, directAddressAllowed]
  rw [henabled, hpresent, hrequestShape, hrequestPublic]
  dsimp
  rw [targetAllowedWith, directAddressAllowed, hreturnShape, hreturnPublic, hpage]
  rfl

end DshReach.CloudIsolation
