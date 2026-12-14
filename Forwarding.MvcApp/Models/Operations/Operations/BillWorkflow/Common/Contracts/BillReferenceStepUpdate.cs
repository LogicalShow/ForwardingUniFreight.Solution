using System;
using System.Collections.Generic;

namespace BillWorkflow.Common.Contracts
{
    public class BillReferenceStepUpdate
    {
        public Guid BillReviewId { get; set; }
        public IReadOnlyList<ReferenceResolution> ReferenceResolutions { get; set; }
    }
}
