namespace BillWorkflow.Common.Contracts
{
    public class SubmitReferenceStepResult
    {
        public BillReviewProgress Progress { get; set; }
        public BillReferenceStepResolution NextResolution { get; set; }
    }
}
